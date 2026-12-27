import {
  type Dispute,
  type Payment,
  PaymentError,
  type PaymentEvent,
  type PaymentEventType,
  type PaymentStatus,
  type RefundStatus,
  type WebhookRequest,
  WebhookVerificationError,
} from "@antelopejs/interface-payment";

import { type Account, GetAccount } from "./accounts";
import { Translating } from "./errors";
import { type Guard, ParseAs } from "./guards";
import { PayPalApiError, type PayPalClient } from "./http";
import { AssertEventId } from "./ids";
import { LookUp } from "./lookup";
import { HasPayments, ToEpochMillis, ToPayment } from "./mapping";
import { ToAmount } from "./money";
import { CompleteOrder, IsAwaitingCompletion, ReadOrder } from "./orders";
import { LoadRefund, OrderOf, OrderOfCapture } from "./refunds";
import {
  IsAuthorization,
  IsDispute,
  IsEvent,
  IsRefund,
  type PayPalDispute,
  type PayPalEvent,
} from "./resources";
import { AssertSigned } from "./signature";

type EventContent = Pick<
  PaymentEvent,
  "dispute" | "payment" | "refund" | "type"
>;
type EventReader = (
  client: PayPalClient,
  event: PayPalEvent,
) => Promise<EventContent | undefined>;

const EVENTS = "/v1/notifications/webhooks-events";
const NOT_FOUND = 404;
const INVALID_ID = "INVALID_RESOURCE_ID";

const EVENT_BY_STATUS = {
  authorized: "payment.authorized",
  canceled: "payment.canceled",
  failed: "payment.failed",
  pending: "payment.pending",
  requires_action: "payment.pending",
  succeeded: "payment.succeeded",
} satisfies Record<PaymentStatus, PaymentEventType>;

const UNSETTLED = new Set<PaymentStatus>([
  "canceled",
  "pending",
  "requires_action",
]);

const EVENT_BY_REFUND_STATUS: Partial<Record<RefundStatus, PaymentEventType>> =
  {
    failed: "refund.failed",
    succeeded: "refund.succeeded",
  };

function resourceOf<T>(event: PayPalEvent, isResource: Guard<T>): T {
  const { event_type, resource } = event;
  if (!isResource(resource)) {
    throw new PaymentError(`PayPal's event does not describe a ${event_type}`);
  }
  return resource;
}

/**
 * PayPal does not capture a wallet payment by itself, so this completes the
 * order, even of a payer who never comes back. PayPal sends an event for the
 * capture, and none for an end without a payment, so only that is reported.
 */
const approvedEvent: EventReader = async (client, event) => {
  const { id } = event.resource;
  if (!id) throw new PaymentError("PayPal's event names no order");
  const order = await ReadOrder(client, id);
  const completed = IsAwaitingCompletion(order)
    ? await CompleteOrder(client, order)
    : order;
  const payment = ToPayment(completed);
  if (payment.status === "failed") return { type: "payment.failed", payment };
  const hasExpired = payment.status === "canceled" && completed !== order;
  return hasExpired ? { type: "payment.canceled", payment } : undefined;
};

/**
 * PayPal does not document the order's status after this cancellation. A
 * succeeded or failed payment keeps its outcome, and so does one under review.
 */
const reversedEvent: EventReader = async (client, event) => {
  const { order_id } = event.resource;
  if (!order_id) throw new PaymentError("PayPal's event names no order");
  const order = await ReadOrder(client, order_id);
  const { redirectUrl: _, ...payment } = ToPayment(order);
  const isUnderReview = payment.status === "pending" && HasPayments(order);
  return UNSETTLED.has(payment.status) && !isUnderReview
    ? { type: "payment.canceled", payment: { ...payment, status: "canceled" } }
    : undefined;
};

function paymentEvent(
  toType: (payment: Payment) => PaymentEventType | undefined,
): EventReader {
  return async (client, event) => {
    const id = OrderOf(resourceOf(event, IsAuthorization));
    if (!id) return undefined;
    const order = await ReadOrder(client, id);
    if (!HasPayments(order)) {
      throw new PaymentError(
        `PayPal announced a payment that order ${id} does not show yet`,
      );
    }
    const payment = ToPayment(order);
    const type = toType(payment);
    return type && { type, payment };
  };
}

/** A declined capture leaves an authorization in place, so the payment says what became of it. */
const outcomeEvent = paymentEvent(({ status }) => EVENT_BY_STATUS[status]);

/**
 * PayPal delivers out of order, so a status that has an event of its own is left
 * to it.
 */
function eventWhile(...statuses: PaymentStatus[]): EventReader {
  return paymentEvent(({ status }) =>
    statuses.includes(status) ? EVENT_BY_STATUS[status] : undefined,
  );
}

const capturedEvent = paymentEvent(({ id, status }) => {
  if (status === "succeeded") return "payment.succeeded";
  throw new PaymentError(
    `PayPal announced a capture that order ${id} does not show yet`,
  );
});

const refundEvent: EventReader = async (client, event) => {
  const refund = await LoadRefund(client, resourceOf(event, IsRefund));
  const type = refund && EVENT_BY_REFUND_STATUS[refund.status];
  return type && { type, refund };
};

async function disputedOrder(client: PayPalClient, dispute: PayPalDispute) {
  const transaction = dispute.disputed_transactions?.[0]?.seller_transaction_id;
  if (!transaction) return undefined;
  try {
    return await OrderOfCapture(client, encodeURIComponent(transaction));
  } catch (cause) {
    if (cause instanceof PayPalApiError && cause.status === NOT_FOUND) {
      return undefined;
    }
    throw cause;
  }
}

const disputeEvent: EventReader = async (client, event) => {
  const opened = resourceOf(event, IsDispute);
  const payment = await disputedOrder(client, opened);
  if (!payment || !opened.dispute_amount) return undefined;
  const dispute: Dispute = {
    id: opened.dispute_id,
    payment,
    amount: ToAmount(opened.dispute_amount),
    createdAt: ToEpochMillis(opened.create_time ?? event.create_time),
  };
  if (opened.reason) dispute.reason = opened.reason;
  return { type: "dispute.opened", dispute };
};

const READERS = {
  "CHECKOUT.ORDER.APPROVED": approvedEvent,
  "CHECKOUT.PAYMENT-APPROVAL.REVERSED": reversedEvent,
  "CUSTOMER.DISPUTE.CREATED": disputeEvent,
  "PAYMENT.AUTHORIZATION.CREATED": eventWhile(
    "authorized",
    "failed",
    "pending",
  ),
  "PAYMENT.AUTHORIZATION.VOIDED": eventWhile("canceled"),
  "PAYMENT.CAPTURE.COMPLETED": capturedEvent,
  "PAYMENT.CAPTURE.DECLINED": outcomeEvent,
  "PAYMENT.CAPTURE.DENIED": outcomeEvent,
  "PAYMENT.CAPTURE.PENDING": eventWhile("pending"),
  "PAYMENT.CAPTURE.REFUNDED": refundEvent,
  "PAYMENT.REFUND.COMPLETED": refundEvent,
  "PAYMENT.REFUND.FAILED": refundEvent,
} satisfies Record<string, EventReader>;

function parseEvent(body: Uint8Array): PayPalEvent {
  const event = ParseAs(Buffer.from(body).toString("utf8"), IsEvent);
  if (!event) throw new PaymentError("The delivery's body is no event");
  return event;
}

async function readEvent(
  client: PayPalClient,
  id: string,
): Promise<PayPalEvent> {
  AssertEventId(id);
  try {
    return await client.send(
      { method: "GET", path: `${EVENTS}/${id}` },
      IsEvent,
    );
  } catch (cause) {
    const isUnknown =
      cause instanceof PayPalApiError &&
      (cause.status === NOT_FOUND || cause.errorName === INVALID_ID);
    if (!isUnknown) throw cause;
    throw new WebhookVerificationError(`PayPal holds no event ${id}`);
  }
}

async function verify(
  request: WebhookRequest,
  account: Account,
): Promise<PaymentEvent | undefined> {
  await AssertSigned(request, account);
  const named = parseEvent(request.body);
  if (!LookUp<EventReader>(READERS, named.event_type)) return undefined;
  return Translating({ id: named.id, entity: "payment" }, async () => {
    const event = await readEvent(account.client, named.id);
    const read = LookUp<EventReader>(READERS, event.event_type);
    const content = await read?.(account.client, event);
    return (
      content && {
        ...content,
        id: event.id,
        createdAt: ToEpochMillis(event.create_time),
      }
    );
  });
}

/**
 * Verifies a delivery and normalises it. PayPal signs only a CRC32 of the body,
 * so the body serves to name the event, and every field returned comes from
 * PayPal's API. A delivery not settled within `timeoutMs` is refused as an
 * outage, and PayPal sends it again.
 */
export async function VerifyWebhook(
  request: WebhookRequest,
  provider?: string,
): Promise<PaymentEvent | undefined> {
  const account = GetAccount(provider);
  const { timeoutMs } = account;
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const message = `PayPal did not settle the delivery within ${timeoutMs} ms`;
      reject(new PaymentError(message, "unreachable"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([verify(request, account), expiry]);
  } finally {
    clearTimeout(timer);
  }
}
