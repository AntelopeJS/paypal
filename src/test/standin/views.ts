import type { JsonObject } from "./json";
import { MoneyView } from "./money";
import { ApprovalUrl } from "./problems";
import type {
  SimOrder,
  SimPayment,
  SimRefund,
  SimState,
  SimToken,
} from "./state";
import authorizationFixture from "./fixtures/authorization.json";
import captureFixture from "./fixtures/capture.json";
import orderCreatedFixture from "./fixtures/order-created.json";
import orderVaultedFixture from "./fixtures/order-vaulted.json";
import orderFixture from "./fixtures/order.json";
import tokensFixture from "./fixtures/payment-tokens.json";
import refundFixture from "./fixtures/refund.json";

const AWAITING_PAYER = new Set(["CREATED", "PAYER_ACTION_REQUIRED"]);
const PAYMENTS = "/v2/payments";

function link(state: SimState, rel: string, path: string): JsonObject {
  return { rel, href: `${state.baseUrl}${path}`, method: "GET" };
}

function related(order: SimOrder): JsonObject {
  return {
    related_ids: {
      order_id: order.id,
      authorization_id: order.authorization?.id,
    },
  };
}

function common(payment: SimPayment): JsonObject {
  return {
    id: payment.id,
    status: payment.status,
    status_details: payment.reason ? { reason: payment.reason } : undefined,
    amount: MoneyView(payment.amount),
    custom_id: payment.customId,
    invoice_id: undefined,
    create_time: payment.createdAt,
    update_time: payment.createdAt,
  };
}

export function AuthorizationView(
  state: SimState,
  order: SimOrder,
  authorization: SimPayment,
): JsonObject {
  return {
    ...structuredClone(authorizationFixture),
    ...common(authorization),
    supplementary_data: related(order),
    links: [
      link(state, "self", `${PAYMENTS}/authorizations/${authorization.id}`),
      link(state, "up", `/v2/checkout/orders/${order.id}`),
    ],
  };
}

export function CaptureView(
  state: SimState,
  order: SimOrder,
  capture: SimPayment,
): JsonObject {
  const parent = order.authorization
    ? `${PAYMENTS}/authorizations/${order.authorization.id}`
    : `/v2/checkout/orders/${order.id}`;
  return {
    ...structuredClone(captureFixture),
    ...common(capture),
    seller_receivable_breakdown: undefined,
    supplementary_data: related(order),
    links: [
      link(state, "self", `${PAYMENTS}/captures/${capture.id}`),
      link(state, "refund", `${PAYMENTS}/captures/${capture.id}/refund`),
      link(state, "up", parent),
    ],
  };
}

export function RefundView(state: SimState, refund: SimRefund): JsonObject {
  return {
    ...structuredClone(refundFixture),
    ...common(refund),
    note: undefined,
    seller_payable_breakdown: undefined,
    links: [
      link(state, "self", `${PAYMENTS}/refunds/${refund.id}`),
      link(state, "up", `${PAYMENTS}/captures/${refund.capture}`),
    ],
  };
}

function sourceView(order: SimOrder): JsonObject {
  const { paypal } = orderVaultedFixture.payment_source;
  if (AWAITING_PAYER.has(order.status)) return { paypal: {} };
  const { attributes, ...wallet } = structuredClone(paypal);
  if (!order.token || !order.saveFor) return { paypal: wallet };
  const vault: JsonObject = {
    ...attributes.vault,
    id: order.token.id,
    customer: { id: order.token.customer },
  };
  return { paypal: { ...wallet, attributes: { vault } } };
}

function paymentsView(
  state: SimState,
  order: SimOrder,
): JsonObject | undefined {
  const { authorization, captures, refunds } = order;
  if (!authorization && captures.length === 0) return undefined;
  return {
    authorizations: authorization && [
      AuthorizationView(state, order, authorization),
    ],
    captures:
      captures.length > 0
        ? captures.map((capture) => CaptureView(state, order, capture))
        : undefined,
    refunds:
      refunds.length > 0
        ? refunds.map((refund) => RefundView(state, refund))
        : undefined,
  };
}

/** `return=representation`: the documented order, with what the request and the payer decided. */
export function OrderView(state: SimState, order: SimOrder): JsonObject {
  const isAwaiting = AWAITING_PAYER.has(order.status);
  const base = isAwaiting ? orderCreatedFixture : orderFixture;
  return {
    ...structuredClone(base),
    id: order.id,
    intent: order.intent,
    status: order.status,
    create_time: order.createdAt,
    payment_source: order.hasSource ? sourceView(order) : undefined,
    purchase_units: [
      {
        reference_id: order.referenceId,
        custom_id: order.customId,
        description: order.description,
        amount: MoneyView(order.amount),
        payments: paymentsView(state, order),
      },
    ],
    links: [
      link(state, "self", `/v2/checkout/orders/${order.id}`),
      ...(isAwaiting
        ? [{ rel: "approve", href: ApprovalUrl(order.id), method: "GET" }]
        : []),
    ],
  };
}

function sourceOfToken({ kind }: SimToken): JsonObject {
  const [documented] = tokensFixture.payment_tokens;
  if (kind === "paypal") return structuredClone(documented.payment_source);
  const card = { brand: "VISA", last_digits: "1111", expiry: "2031-02" };
  return { [kind]: kind === "card" ? card : {} };
}

export function TokenView(state: SimState, token: SimToken): JsonObject {
  const [documented] = tokensFixture.payment_tokens;
  return {
    ...structuredClone(documented),
    id: token.id,
    customer: { id: token.customer },
    payment_source: sourceOfToken(token),
    links: [link(state, "self", `/v3/vault/payment-tokens/${token.id}`)],
  };
}
