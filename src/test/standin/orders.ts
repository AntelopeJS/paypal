import { type JsonObject, At, TextAt } from "./json";
import { ParseMoney } from "./money";
import { Authorize, Capture } from "./payments";
import {
  Documented,
  Invalid,
  NotFound,
  PayerActionRequired,
  Unprocessable,
} from "./problems";
import type { Reply, SimRequest } from "./server";
import {
  NewPaymentId,
  NewTokenId,
  type SimOrder,
  type SimState,
  type SimToken,
} from "./state";
import { OrderView } from "./views";
import reversedFixture from "./fixtures/event-approval-reversed.json";
import intentFixture from "./fixtures/order-422-intent.json";

const CREATED = 201;
const OK = 200;
const NO_CONTENT = 204;
const REFERENCE_LIMIT = 256;
const CUSTOM_ID_LIMIT = 255;
const AUTHORIZE = "AUTHORIZE";
const ORDER_APPROVED = "CHECKOUT.ORDER.APPROVED";

export function FindOrder(state: SimState, id: string): SimOrder {
  const order = state.orders.get(id);
  if (!order) throw NotFound();
  return order;
}

function limited(text: string | undefined, limit: number): string | undefined {
  if (text !== undefined && (text.length === 0 || text.length > limit)) {
    throw Invalid("INVALID_STRING_LENGTH");
  }
  return text;
}

/** `POST /v2/checkout/orders`, for a payer to approve or for a saved method to pay. */
export function CreateOrder(state: SimState, { body }: SimRequest): Reply {
  const unit = At(body, "purchase_units", "0");
  const wallet = At(body, "payment_source", "paypal");
  const customer = TextAt(wallet, "attributes", "customer", "id");
  const isSaving =
    TextAt(wallet, "attributes", "vault", "store_in_vault") === "ON_SUCCESS";
  if (wallet && !TextAt(wallet, "experience_context", "return_url")) {
    throw Invalid("MISSING_REQUIRED_PARAMETER");
  }
  const order: SimOrder = {
    id: NewPaymentId(),
    intent: TextAt(body, "intent") ?? "",
    status: wallet ? "PAYER_ACTION_REQUIRED" : "CREATED",
    amount: ParseMoney(At(unit, "amount")),
    referenceId:
      limited(TextAt(unit, "reference_id"), REFERENCE_LIMIT) ?? "default",
    customId: limited(TextAt(unit, "custom_id"), CUSTOM_ID_LIMIT),
    description: TextAt(unit, "description"),
    createdAt: state.timestamp(),
    hasSource: wallet !== undefined,
    saveFor: isSaving ? customer : undefined,
    captures: [],
    refunds: [],
  };
  state.orders.set(order.id, order);
  return { status: CREATED, body: () => OrderView(state, order) };
}

export function GetOrder(state: SimState, id: string): Reply {
  const order = FindOrder(state, id);
  return { status: OK, body: () => OrderView(state, order) };
}

/** `PATCH`, for the two attributes the module changes, on an order not completed. */
export function PatchOrder(
  state: SimState,
  { body }: SimRequest,
  id: string,
): Reply {
  const order = FindOrder(state, id);
  if (order.status === "COMPLETED") {
    throw Unprocessable("ORDER_ALREADY_COMPLETED");
  }
  const customIdPath = `/purchase_units/@reference_id=='${order.referenceId}'/custom_id`;
  const patches = At(body, "patches");
  for (const patch of Array.isArray(patches) ? patches : []) {
    const value = TextAt(patch, "value") ?? "";
    const path = TextAt(patch, "path");
    if (TextAt(patch, "op") !== "replace") {
      throw Invalid("INVALID_PATCH_OPERATION");
    }
    if (path === "/intent") order.intent = value;
    else if (path === customIdPath) {
      order.customId = limited(value, CUSTOM_ID_LIMIT);
    } else throw Unprocessable("NOT_PATCHABLE");
  }
  return { status: NO_CONTENT };
}

/** The saved method a completion names, checked against the vault. */
function chargedToken(state: SimState, body: JsonObject): SimToken | undefined {
  const id = TextAt(body, "payment_source", "paypal", "vault_id");
  if (!id) return undefined;
  const token = state.tokens.get(id);
  if (!token) throw Unprocessable("TOKEN_ID_NOT_FOUND");
  return token;
}

function assertCompletable(order: SimOrder, action: string): void {
  const isAuthorizing = action === "authorize";
  if ((order.intent === AUTHORIZE) !== isAuthorizing) {
    throw Documented(intentFixture);
  }
  if (order.status === "COMPLETED") {
    throw Unprocessable(
      isAuthorizing ? "ORDER_ALREADY_AUTHORIZED" : "ORDER_ALREADY_CAPTURED",
    );
  }
  if (order.status === "VOIDED") {
    throw Unprocessable("ORDER_COMPLETED_OR_VOIDED");
  }
  if (order.isExpired) throw Unprocessable("ORDER_EXPIRED");
}

function saveWallet(state: SimState, order: SimOrder): void {
  if (!order.saveFor) return;
  order.token = { id: NewTokenId(), customer: order.saveFor };
  state.tokens.set(order.token.id, order.token);
}

/** `POST …/capture` and `POST …/authorize`: one of either per order. */
export function CompleteOrder(
  state: SimState,
  { body }: SimRequest,
  [id = "", action = ""]: string[],
): Reply {
  const order = FindOrder(state, id);
  assertCompletable(order, action);
  const token = chargedToken(state, body);
  if (!token && order.status !== "APPROVED") {
    throw Unprocessable("ORDER_NOT_APPROVED");
  }
  const refusal = token ? token.refusal : order.refusal;
  if (refusal === "PAYER_ACTION_REQUIRED") {
    order.status = refusal;
    order.refusal = undefined;
    throw PayerActionRequired(order.id);
  }
  if (refusal) throw Unprocessable(refusal);
  order.status = "COMPLETED";
  order.hasSource = true;
  order.token = token;
  saveWallet(state, order);
  if (action === "authorize") Authorize(state, order);
  else Capture(state, order, order.amount);
  return { status: CREATED, body: () => OrderView(state, order) };
}

/** The payer approving the order on PayPal's page, with what completing it will lead to. */
export function ApproveOrder(
  state: SimState,
  id: string,
  refusal?: string,
): void {
  const order = FindOrder(state, id);
  order.status = "APPROVED";
  order.refusal = refusal;
  state.events.push({
    type: ORDER_APPROVED,
    order: id,
    body: {
      id: `WH-${NewPaymentId()}`,
      event_version: "1.0",
      create_time: state.timestamp(),
      resource_type: "checkout-order",
      resource_version: "2.0",
      event_type: ORDER_APPROVED,
      summary: "An order has been approved by buyer",
      resource: OrderView(state, order),
    },
  });
}

/** PayPal canceling an approved order that was not captured in time. */
export function ReverseApproval(state: SimState, id: string): void {
  const order = FindOrder(state, id);
  order.status = "VOIDED";
  state.events.push({
    type: reversedFixture.event_type,
    order: id,
    body: {
      ...structuredClone(reversedFixture),
      id: `WH-${NewPaymentId()}`,
      create_time: state.timestamp(),
      resource: { ...structuredClone(reversedFixture.resource), order_id: id },
    },
  });
}
