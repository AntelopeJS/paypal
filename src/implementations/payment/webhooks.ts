import {
  type Dispute,
  type Payment,
  PaymentError,
  type PaymentEvent,
  type PaymentEventType,
  type PaymentStatus,
  type RefundStatus,
  type WebhookRequest,
} from "@antelopejs/interface-payment";

import { GetAccount } from "./accounts";
import { Translating } from "./errors";
import { type Guard, ParseAs } from "./guards";
import { PayPalApiError, type PayPalClient } from "./http";
import { LookUp } from "./lookup";
import { ToEpochMillis, ToPayment } from "./mapping";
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
import { AssertGenuine } from "./signature";

type EventContent = Pick<
  PaymentEvent,
  "dispute" | "payment" | "refund" | "type"
>;
type EventReader = (
  client: PayPalClient,
  event: PayPalEvent,
) => Promise<EventContent | undefined>;

const NOT_FOUND = 404;

const EVENT_BY_STATUS = {
  authorized: "payment.authorized",
  canceled: "payment.canceled",
  failed: "payment.failed",
  pending: "payment.pending",
  requires_action: "payment.pending",
  succeeded: "payment.succeeded",
} satisfies Record<PaymentStatus, PaymentEventType>;

/** The statuses of a payment that has neither gone through nor been refused. */
const OPEN = new Set<PaymentStatus>(["canceled", "pending", "requires_action"]);

const EVENT_BY_REFUND_STATUS: Partial<Record<RefundStatus, PaymentEventType>> =
  {
    failed: "refund.failed",
    succeeded: "refund.succeeded",
  };

function resourceOf<T>(event: PayPalEvent, isResource: Guard<T>): T {
  const { event_type, resource } = event;
  if (!isResource(resource)) {
    throw new PaymentError(
      `The delivery is genuine but does not describe a ${event_type} event`,
    );
  }
  return resource;
}

async function readPayment(client: PayPalClient, order: string) {
  return ToPayment(await ReadOrder(client, order));
}

/**
 * The payer approved an order. PayPal does not capture a wallet payment by
 * itself, so this is where a payer who never comes back is not lost: the order
 * is completed here. What follows has its own delivery, so only an end without
 * a payment, which PayPal sends no event for, is reported from this one.
 */
const approvedEvent: EventReader = async (client, event) => {
  const { id } = event.resource;
  if (!id) throw new PaymentError("The delivery names no order");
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
 * PayPal canceled an approved order nobody completed in time. Its delivery says
 * so whatever status PayPal gives the order, which it does not document. A
 * payment that did go through, or was refused, keeps the outcome it had.
 */
const reversedEvent: EventReader = async (client, event) => {
  const { order_id } = event.resource;
  if (!order_id) throw new PaymentError("The delivery names no order");
  const { redirectUrl: _, ...payment } = await readPayment(client, order_id);
  return OPEN.has(payment.status)
    ? { type: "payment.canceled", payment: { ...payment, status: "canceled" } }
    : undefined;
};

/** Reports the payment a capture or an authorization was made on, as PayPal holds it now. */
function paymentEvent(
  toType: (payment: Payment) => PaymentEventType | undefined,
): EventReader {
  return async (client, event) => {
    const order = OrderOf(resourceOf(event, IsAuthorization));
    if (!order) return undefined;
    const payment = await readPayment(client, order);
    const type = toType(payment);
    return type && { type, payment };
  };
}

/** A declined capture leaves an authorization in place, so the payment says what became of it. */
const outcomeEvent = paymentEvent(({ status }) => EVENT_BY_STATUS[status]);

/** PayPal also voids what a partial capture left of an authorization, which cancels nothing. */
const voidedEvent = paymentEvent(({ status }) =>
  status === "canceled" ? "payment.canceled" : undefined,
);

const refundEvent: EventReader = async (client, event) => {
  const refund = await LoadRefund(client, resourceOf(event, IsRefund));
  const type = refund && EVENT_BY_REFUND_STATUS[refund.status];
  return type && { type, refund };
};

/** The order behind a disputed transaction, or nothing when it was not made on one. */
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
  "PAYMENT.AUTHORIZATION.CREATED": paymentEvent(() => "payment.authorized"),
  "PAYMENT.AUTHORIZATION.VOIDED": voidedEvent,
  "PAYMENT.CAPTURE.COMPLETED": paymentEvent(() => "payment.succeeded"),
  "PAYMENT.CAPTURE.DECLINED": outcomeEvent,
  "PAYMENT.CAPTURE.DENIED": outcomeEvent,
  "PAYMENT.CAPTURE.PENDING": paymentEvent(() => "payment.pending"),
  "PAYMENT.CAPTURE.REFUNDED": refundEvent,
  "PAYMENT.REFUND.COMPLETED": refundEvent,
  "PAYMENT.REFUND.FAILED": refundEvent,
} satisfies Record<string, EventReader>;

function parseEvent(body: Uint8Array): PayPalEvent {
  const event = ParseAs(Buffer.from(body).toString("utf8"), IsEvent);
  if (!event) {
    throw new PaymentError("The delivery is genuine but its body is no event");
  }
  return event;
}

/**
 * Verifies a delivery and normalises it. PayPal signs the raw body, so once the
 * signature holds, the type, the refund and the dispute are read from it; a
 * payment is read back from the API.
 */
export async function VerifyWebhook(
  request: WebhookRequest,
  provider?: string,
): Promise<PaymentEvent | undefined> {
  const account = GetAccount(provider);
  await AssertGenuine(request, account);
  const event = parseEvent(request.body);
  const read = LookUp<EventReader>(READERS, event.event_type);
  if (!read) return undefined;
  const content = await Translating({ id: event.id, entity: "payment" }, () =>
    read(account.client, event),
  );
  return (
    content && {
      ...content,
      id: event.id,
      createdAt: ToEpochMillis(event.create_time),
    }
  );
}
