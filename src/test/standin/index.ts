import type { WebhookRequest } from "@antelopejs/interface-payment";

import { type JsonObject, TextAt } from "./json";
import {
  ApproveOrder,
  CompleteOrder,
  CreateOrder,
  FindOrder,
  GetOrder,
  PatchOrder,
  ReverseApproval,
} from "./orders";
import {
  CaptureAuthorization,
  GetCapture,
  GetRefund,
  RefundCapture,
  SettleRefund,
  VoidAuthorization,
} from "./payments";
import {
  type Fault,
  type RecordedCall,
  type Reply,
  type Route,
  type SimCredentials,
  type SimRequest,
  SimServer,
} from "./server";
import { ServeCertificate, WebhookSigner } from "./signing";
import { NewTokenId, SimState, type SimToken } from "./state";
import { CreateSetupToken, DeleteToken, GetToken, ListTokens } from "./vault";

type Handler = (
  state: SimState,
  request: SimRequest,
  params: string[],
) => Reply;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ORDER_KEYS_MS = 6 * HOUR_MS;
const VAULT_KEYS_MS = 3 * HOUR_MS;
const PAYMENT_KEYS_MS = 45 * DAY_MS;
const ID = "([^/]+)";
const ORDERS = "/v2/checkout/orders";
const PAYMENTS = "/v2/payments";
const VAULT = "/v3/vault";

export const STAND_IN_CREDENTIALS: SimCredentials = {
  clientId: "stand-in-client",
  clientSecret: "stand-in-client-secret",
};

/** What a payer's approval, or a later step, turns into. */
export interface Outcome {
  status: string;
  reason: string;
}

function routes(state: SimState): Route[] {
  const route = (
    method: string,
    path: string,
    handler: Handler,
    keepsKeysForMs?: number,
  ): Route => ({
    method,
    pattern: new RegExp(`^${path}$`),
    handler: (request, params) => handler(state, request, params),
    keepsKeysForMs,
  });
  const byId =
    (handler: (of: SimState, id: string) => Reply): Handler =>
    (of, _request, [id = ""]) =>
      handler(of, id);
  const withBody =
    (
      handler: (of: SimState, request: SimRequest, id: string) => Reply,
    ): Handler =>
    (of, request, [id = ""]) =>
      handler(of, request, id);
  const complete = `${ORDERS}/${ID}/(authorize|capture)`;
  const authorization = `${PAYMENTS}/authorizations/${ID}`;
  const capture = `${PAYMENTS}/captures/${ID}`;
  const token = `${VAULT}/payment-tokens`;
  return [
    route("POST", ORDERS, CreateOrder, ORDER_KEYS_MS),
    route("GET", `${ORDERS}/${ID}`, byId(GetOrder)),
    route("PATCH", `${ORDERS}/${ID}`, withBody(PatchOrder)),
    route("POST", complete, CompleteOrder, ORDER_KEYS_MS),
    route(
      "POST",
      `${authorization}/capture`,
      withBody(CaptureAuthorization),
      PAYMENT_KEYS_MS,
    ),
    route(
      "POST",
      `${authorization}/void`,
      byId(VoidAuthorization),
      PAYMENT_KEYS_MS,
    ),
    route("GET", capture, byId(GetCapture)),
    route(
      "POST",
      `${capture}/refund`,
      withBody(RefundCapture),
      PAYMENT_KEYS_MS,
    ),
    route("GET", `${PAYMENTS}/refunds/${ID}`, byId(GetRefund)),
    route("POST", `${VAULT}/setup-tokens`, CreateSetupToken, VAULT_KEYS_MS),
    route("GET", token, ListTokens),
    route("GET", `${token}/${ID}`, byId(GetToken)),
    route("DELETE", `${token}/${ID}`, byId(DeleteToken)),
  ];
}

/**
 * PayPal as this module sees it: an HTTP server holding orders, payments and
 * vault tokens in memory, and the payer and the webhook sender as methods.
 */
export class StandIn {
  readonly signer = new WebhookSigner();
  private readonly state = new SimState();
  private readonly server: SimServer;
  private readonly restoreFetch = ServeCertificate(this.signer);

  constructor() {
    this.server = new SimServer(STAND_IN_CREDENTIALS, routes(this.state));
  }

  async start(): Promise<string> {
    this.state.baseUrl = await this.server.start();
    return this.state.baseUrl;
  }

  stop(): Promise<void> {
    this.restoreFetch();
    return this.server.stop();
  }

  get calls(): readonly RecordedCall[] {
    return this.server.calls;
  }

  get connections(): number {
    return this.server.connections;
  }

  /** The calls made to paths that match, the most recent last. */
  callsTo(method: string, path: RegExp): RecordedCall[] {
    return this.calls.filter(
      (call) => call.method === method && path.test(call.path),
    );
  }

  setLatency(ms: number): void {
    this.server.latencyMs = ms;
  }

  injectFault(fault: Fault, times?: number): void {
    this.server.injectFault(fault, times);
  }

  clearFaults(): void {
    this.server.clearFaults();
  }

  revokeTokens(): void {
    this.server.revokeTokens();
  }

  /** A PayPal account a customer has already saved. */
  saveMethod(
    customer: string,
    options: Pick<SimToken, "isCard" | "refusal"> = {},
  ): string {
    const token = { ...options, id: NewTokenId(), customer };
    this.state.tokens.set(token.id, token);
    return token.id;
  }

  /** The payer approving a payment on PayPal's page and closing the tab. */
  approve(order: string, refusal?: string): void {
    ApproveOrder(this.state, order, refusal);
  }

  /** The time PayPal gives to complete an order running out. */
  expire(order: string): void {
    FindOrder(this.state, order).isExpired = true;
  }

  /** PayPal giving up on an approved order nobody captured. */
  reverse(order: string): void {
    ReverseApproval(this.state, order);
  }

  /** Makes the next capture end other than `COMPLETED`. */
  scriptCapture(outcome: Outcome): void {
    this.state.nextCapture = outcome;
  }

  /** Makes the next refund end other than `COMPLETED`. */
  scriptRefund(outcome: Outcome): void {
    this.state.nextRefund = outcome;
  }

  settleRefund(id: string, status: "COMPLETED" | "FAILED"): void {
    SettleRefund(this.state, id, status);
  }

  /** The webhooks PayPal would send about an order, oldest first. */
  eventsOf(order: string): JsonObject[] {
    return this.state.events
      .filter((event) => event.order === order)
      .map(({ body }) => body);
  }

  /** The latest webhook of a type about an order, signed for `webhookId`. */
  deliver(order: string, type: string, webhookId: string): WebhookRequest {
    const event = this.eventsOf(order)
      .filter((each) => TextAt(each, "event_type") === type)
      .pop();
    if (!event) throw new Error(`PayPal sent no ${type} for ${order}`);
    return this.sign(event, webhookId);
  }

  sign(event: JsonObject, webhookId: string): WebhookRequest {
    return this.signer.sign(
      JSON.stringify(event),
      webhookId,
      this.state.timestamp(),
    );
  }
}

const STAND_IN = Symbol.for("antelopejs.paypal.stand-in");
type Registry = Record<symbol, StandIn | undefined>;

export function RegisterStandIn(standIn: StandIn): void {
  const registry: Registry = globalThis;
  registry[STAND_IN] = standIn;
}

/** The stand-in this run uses, or nothing when it runs against PayPal's sandbox. */
export function CurrentStandIn(): StandIn | undefined {
  const registry: Registry = globalThis;
  return registry[STAND_IN];
}
