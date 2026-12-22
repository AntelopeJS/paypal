import {
  type Amount,
  InvalidPaymentStateError,
  PaymentError,
} from "@antelopejs/interface-payment";

import type { PaymentSource } from "./approval";
import { IsObject } from "./guards";
import { PayPalApiError, type PayPalClient } from "./http";
import { RequestId } from "./ids";
import {
  IsRefusal,
  RecordOfOrder,
  ToPaymentStatus,
  UnitOf,
  VOIDED,
  WriteReference,
} from "./mapping";
import { ToMoney } from "./money";
import { type OrderRecord, WriteOrderRecord } from "./record";
import { IsOrder, type PayPalOrder } from "./resources";

const ORDERS = "/v2/checkout/orders";
const AUTHORIZE = "AUTHORIZE";
const CAPTURE = "CAPTURE";
const APPROVED = "APPROVED";
const PAYER_ACTION_REQUIRED = "PAYER_ACTION_REQUIRED";
const ORDER_EXPIRED = "ORDER_EXPIRED";
const CONFLICT = 409;
const REFERENCE_LIMIT = 256;

/** Issues meaning another call completed or closed the order first. */
const OVERTAKEN = new Set([
  "ACTION_DOES_NOT_MATCH_INTENT",
  "ORDER_ALREADY_AUTHORIZED",
  "ORDER_ALREADY_CAPTURED",
  "ORDER_COMPLETED_OR_VOIDED",
]);

export interface OrderDraft {
  amount: Amount;
  reference: string;
  authorizeOnly?: boolean;
  description?: string;
  record: OrderRecord;
  /** How the payer will approve the order; absent when a saved method pays. */
  paymentSource?: PaymentSource;
}

export function ReadOrder(
  client: PayPalClient,
  id: string,
): Promise<PayPalOrder> {
  return client.send({ method: "GET", path: `${ORDERS}/${id}` }, IsOrder);
}

export function OpenOrder(
  client: PayPalClient,
  draft: OrderDraft,
  requestId: string,
): Promise<PayPalOrder> {
  const reference = WriteReference(draft.reference);
  if (reference.length > REFERENCE_LIMIT) {
    throw new PaymentError(
      `PayPal keeps ${REFERENCE_LIMIT} characters of reference, and this one takes ${reference.length}`,
      "INVALID_STRING_LENGTH",
    );
  }
  return client.send(
    {
      method: "POST",
      path: ORDERS,
      requestId,
      body: {
        intent: draft.authorizeOnly ? AUTHORIZE : CAPTURE,
        purchase_units: [
          {
            reference_id: reference,
            custom_id: WriteOrderRecord(draft.record),
            description: draft.description || undefined,
            amount: ToMoney(draft.amount),
          },
        ],
        payment_source: draft.paymentSource,
      },
    },
    IsOrder,
  );
}

/**
 * Records why an order will never be completed, and turns its intent around in
 * the same PATCH. PayPal refuses a capture of an order meant for authorization
 * and the reverse, so a completion racing this one fails at PayPal, whichever
 * process it runs in.
 */
export async function CloseOrder(
  client: PayPalClient,
  order: PayPalOrder,
  closing: Pick<OrderRecord, "canceled" | "refusal">,
): Promise<PayPalOrder> {
  const unit = UnitOf(order);
  const record = RecordOfOrder(order);
  if (!record) {
    throw new InvalidPaymentStateError(
      `Order ${order.id} was not created by this module, which does not close it`,
      ToPaymentStatus(order),
    );
  }
  const intent = order.intent === AUTHORIZE ? CAPTURE : AUTHORIZE;
  const customId = WriteOrderRecord({ ...record, ...closing });
  const path = `/purchase_units/@reference_id=='${unit.reference_id}'/custom_id`;
  await client.execute({
    method: "PATCH",
    path: `${ORDERS}/${order.id}`,
    body: [
      { op: "replace", path: "/intent", value: intent },
      { op: "replace", path, value: customId },
    ],
  });
  return {
    ...order,
    intent,
    purchase_units: [{ ...unit, custom_id: customId }],
  };
}

function afterRefusal(
  client: PayPalClient,
  order: PayPalOrder,
  cause: PayPalApiError,
): PayPalOrder | Promise<PayPalOrder> {
  if (cause.issues.some((issue) => OVERTAKEN.has(issue))) {
    return ReadOrder(client, order.id);
  }
  if (cause.issues.includes(ORDER_EXPIRED)) {
    return { ...order, status: VOIDED };
  }
  const canAct = !RecordOfOrder(order)?.offSession;
  if (canAct && cause.issues.includes(PAYER_ACTION_REQUIRED)) {
    const links = [...cause.links, ...(order.links ?? [])];
    return { ...order, status: PAYER_ACTION_REQUIRED, links };
  }
  const refusal = cause.issues.find(IsRefusal);
  if (!refusal) throw cause;
  return CloseOrder(client, order, { refusal });
}

async function complete(
  client: PayPalClient,
  order: PayPalOrder,
  savedMethod: PaymentSource | undefined,
): Promise<PayPalOrder> {
  const action = order.intent === AUTHORIZE ? "authorize" : "capture";
  try {
    const answer = await client.send(
      {
        method: "POST",
        path: `${ORDERS}/${order.id}/${action}`,
        body: savedMethod ? { payment_source: savedMethod } : {},
        requestId: savedMethod && RequestId("charge", order.id),
      },
      IsObject,
    );
    const isWhole = IsOrder(answer) && UnitOf(answer).amount !== undefined;
    return isWhole ? answer : await ReadOrder(client, order.id);
  } catch (cause) {
    if (!(cause instanceof PayPalApiError)) throw cause;
    return afterRefusal(client, order, cause);
  }
}

const completions = new Map<string, Promise<PayPalOrder>>();

/**
 * Captures an order, or authorizes one meant for it, and returns the order as it
 * is afterwards: paid, closed on a refusal, waiting for the payer again, or void
 * because its approval came to PayPal's time limit.
 *
 * PayPal takes one capture or authorization per order, so however often this
 * runs, the payer pays once. An approval is completed without a request ID, so
 * PayPal never answers it with an earlier refusal. Calls for one order in one
 * process share a single completion.
 */
export function CompleteOrder(
  client: PayPalClient,
  order: PayPalOrder,
  savedMethod?: PaymentSource,
): Promise<PayPalOrder> {
  const running = completions.get(order.id);
  if (running) return running;
  const completion = complete(client, order, savedMethod).finally(() =>
    completions.delete(order.id),
  );
  completions.set(order.id, completion);
  return completion;
}

/** Whether the payer approved an order of this module that nobody has completed yet. */
export function IsAwaitingCompletion(order: PayPalOrder): boolean {
  const { captures = [], authorizations = [] } = UnitOf(order).payments ?? {};
  const record = RecordOfOrder(order);
  const isOpen = record && !record.refusal && !record.canceled;
  return (
    order.status === APPROVED &&
    Boolean(isOpen) &&
    captures.length + authorizations.length === 0
  );
}

/**
 * Reads an order and completes it if the payer approved it. While another
 * process is completing it, the order is returned as read, still pending.
 */
export async function LoadOrder(
  client: PayPalClient,
  id: string,
): Promise<PayPalOrder> {
  const order = await ReadOrder(client, id);
  if (!IsAwaitingCompletion(order)) return order;
  return CompleteOrder(client, order).catch((cause: unknown) => {
    if (cause instanceof PayPalApiError && cause.status === CONFLICT) {
      return order;
    }
    throw cause;
  });
}
