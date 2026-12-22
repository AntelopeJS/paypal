import { type JsonObject, At, TextAt } from "./json";
import { ParseMoney } from "./money";
import { Documented, NotFound, Unprocessable } from "./problems";
import type { Reply, SimRequest } from "./server";
import {
  NewPaymentId,
  type SimMoney,
  type SimOrder,
  type SimPayment,
  type SimRefund,
  type SimState,
} from "./state";
import { AuthorizationView, CaptureView, RefundView } from "./views";
import authorizedFixture from "./fixtures/event-authorization-created.json";
import voidedFixture from "./fixtures/event-authorization-voided.json";
import completedFixture from "./fixtures/event-capture-completed.json";
import declinedFixture from "./fixtures/event-capture-declined.json";
import pendingFixture from "./fixtures/event-capture-pending-kyc-incomplete.json";
import refundedFixture from "./fixtures/event-capture-refunded.json";
import refundDoneFixture from "./fixtures/event-refund-completed.json";
import exceededFixture from "./fixtures/refund-422-exceeded.json";
import voidCapturedFixture from "./fixtures/void-422-captured.json";

const CREATED = 201;
const OK = 200;
const NO_CONTENT = 204;
const REFUND_CUSTOM_ID_LIMIT = 127;

const CAPTURE_EVENTS = new Map<string, JsonObject>([
  ["COMPLETED", completedFixture],
  ["DECLINED", declinedFixture],
  ["PENDING", pendingFixture],
]);

/** Queues the webhook PayPal documents for a change, around the resource as it is now. */
function announce(
  state: SimState,
  order: SimOrder,
  sample: JsonObject,
  resource: JsonObject,
): void {
  const event = {
    ...structuredClone(sample),
    id: `WH-${NewPaymentId()}`,
    create_time: state.timestamp(),
    resource,
  };
  const type = TextAt(sample, "event_type") ?? "";
  state.events.push({ type, order: order.id, body: event });
}

function newPayment(
  state: SimState,
  order: SimOrder,
  amount: SimMoney,
  status: string,
): SimPayment {
  return {
    id: NewPaymentId(),
    status,
    amount,
    createdAt: state.timestamp(),
    customId: order.customId,
  };
}

export function Authorize(state: SimState, order: SimOrder): void {
  order.authorization = newPayment(state, order, order.amount, "CREATED");
  const view = AuthorizationView(state, order, order.authorization);
  announce(state, order, authorizedFixture, view);
}

export function Capture(
  state: SimState,
  order: SimOrder,
  amount: SimMoney,
): SimPayment {
  const outcome = state.nextCapture;
  state.nextCapture = undefined;
  const status = outcome?.status ?? "COMPLETED";
  const capture = newPayment(state, order, amount, status);
  capture.reason = outcome?.reason;
  order.captures.push(capture);
  const sample = CAPTURE_EVENTS.get(status) ?? completedFixture;
  announce(state, order, sample, CaptureView(state, order, capture));
  return capture;
}

function findAuthorization(state: SimState, id: string) {
  const found = state.find((order) => [order.authorization], id);
  if (!found) throw NotFound();
  return found;
}

function findCapture(state: SimState, id: string) {
  const found = state.find((order) => order.captures, id);
  if (!found) throw NotFound();
  return found;
}

/** `POST /v2/payments/authorizations/{id}/capture`. */
export function CaptureAuthorization(
  state: SimState,
  { body }: SimRequest,
  id: string,
): Reply {
  const { order, payment: authorization } = findAuthorization(state, id);
  if (authorization.status === "VOIDED") {
    throw Unprocessable("AUTHORIZATION_VOIDED");
  }
  if (authorization.status !== "CREATED") {
    throw Unprocessable("AUTHORIZATION_ALREADY_CAPTURED");
  }
  const asked = At(body, "amount");
  const amount = asked ? ParseMoney(asked) : authorization.amount;
  if (amount.units > authorization.amount.units) {
    throw Unprocessable("MAX_CAPTURE_AMOUNT_EXCEEDED");
  }
  const capture = Capture(state, order, amount);
  if (capture.status !== "DECLINED") {
    const isPartial = amount.units < authorization.amount.units;
    authorization.status = isPartial ? "PARTIALLY_CAPTURED" : "CAPTURED";
  }
  return { status: CREATED, body: () => CaptureView(state, order, capture) };
}

/** `POST /v2/payments/authorizations/{id}/void`. */
export function VoidAuthorization(state: SimState, id: string): Reply {
  const { order, payment: authorization } = findAuthorization(state, id);
  if (authorization.status === "VOIDED") {
    throw Unprocessable("PREVIOUSLY_VOIDED");
  }
  if (authorization.status !== "CREATED") {
    throw Documented(voidCapturedFixture);
  }
  authorization.status = "VOIDED";
  const view = AuthorizationView(state, order, authorization);
  announce(state, order, voidedFixture, view);
  return { status: NO_CONTENT };
}

export function GetCapture(state: SimState, id: string): Reply {
  const { order, payment } = findCapture(state, id);
  return { status: OK, body: () => CaptureView(state, order, payment) };
}

function refundable(order: SimOrder, capture: SimPayment): number {
  const refunded = order.refunds
    .filter((refund) => refund.capture === capture.id)
    .filter((refund) => refund.status !== "FAILED")
    .reduce((sum, refund) => sum + refund.amount.units, 0);
  return capture.amount.units - refunded;
}

function settleRefund(state: SimState, order: SimOrder, refund: SimRefund) {
  const capture = order.captures.find(({ id }) => id === refund.capture);
  if (!capture) return;
  if (refund.status === "COMPLETED") {
    const isWhole = refundable(order, capture) === 0;
    capture.status = isWhole ? "REFUNDED" : "PARTIALLY_REFUNDED";
  }
}

/** `POST /v2/payments/captures/{id}/refund`; without an amount, whatever is left. */
export function RefundCapture(
  state: SimState,
  { body }: SimRequest,
  id: string,
): Reply {
  const { order, payment: capture } = findCapture(state, id);
  if (capture.status === "PENDING") throw Unprocessable("PENDING_CAPTURE");
  const left = refundable(order, capture);
  if (left === 0) throw Unprocessable("CAPTURE_FULLY_REFUNDED");
  const customId = TextAt(body, "custom_id");
  if ((customId?.length ?? 0) > REFUND_CUSTOM_ID_LIMIT) {
    throw Unprocessable("INVALID_STRING_LENGTH");
  }
  const asked = At(body, "amount");
  const amount = asked ? ParseMoney(asked) : { ...capture.amount, units: left };
  if (amount.units > left) throw Documented(exceededFixture);
  const outcome = state.nextRefund;
  state.nextRefund = undefined;
  const refund: SimRefund = {
    id: NewPaymentId(),
    capture: capture.id,
    status: outcome?.status ?? "COMPLETED",
    reason: outcome?.reason,
    amount,
    customId,
    createdAt: state.timestamp(),
  };
  order.refunds.push(refund);
  settleRefund(state, order, refund);
  if (refund.status === "COMPLETED") {
    announce(state, order, refundedFixture, RefundView(state, refund));
  }
  return { status: CREATED, body: () => RefundView(state, refund) };
}

/** PayPal finishing, or giving up on, a refund it had left pending. */
export function SettleRefund(
  state: SimState,
  id: string,
  status: "COMPLETED" | "FAILED",
): void {
  const { order, payment: refund } = findRefund(state, id);
  refund.status = status;
  settleRefund(state, order, refund);
  const view = RefundView(state, refund);
  const failed = { ...refundDoneFixture, event_type: "PAYMENT.REFUND.FAILED" };
  const sample = status === "COMPLETED" ? refundDoneFixture : failed;
  announce(state, order, sample, view);
}

function findRefund(state: SimState, id: string) {
  const found = state.find((order) => order.refunds, id);
  if (!found) throw NotFound();
  return found;
}

export function GetRefund(state: SimState, id: string): Reply {
  const { payment } = findRefund(state, id);
  return { status: OK, body: () => RefundView(state, payment) };
}
