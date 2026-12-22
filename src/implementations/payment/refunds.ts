import {
  InvalidPaymentStateError,
  PaymentNotFoundError,
  type Refund,
  type RefundRequest,
} from "@antelopejs/interface-payment";

import { GetAccount } from "./accounts";
import { Translating } from "./errors";
import type { PayPalClient } from "./http";
import { AssertPaymentId, RequestId } from "./ids";
import { ToPaymentStatus, ToRefund, UnitOf } from "./mapping";
import { ToMoney } from "./money";
import { ReadOrder } from "./orders";
import { WriteRefundRecord } from "./record";
import {
  IsCapture,
  IsRefund,
  type PayPalCapture,
  type PayPalLink,
  type PayPalRefund,
} from "./resources";

const CAPTURES = "/v2/payments/captures";
const REFUNDS = "/v2/payments/refunds";
const ORDER_LINK = /\/v2\/checkout\/orders\/([A-Z0-9]+)$/;
const CAPTURE_LINK = /\/v2\/payments\/captures\/([A-Z0-9]+)$/;

function parentOf(links: PayPalLink[] | undefined, pattern: RegExp) {
  const up = (links ?? []).find(({ rel }) => rel === "up");
  return up && pattern.exec(up.href)?.[1];
}

/** The order a capture or an authorization was made on, when it was made on one. */
export function OrderOf(
  payment: Pick<PayPalCapture, "links" | "supplementary_data">,
): string | undefined {
  return (
    payment.supplementary_data?.related_ids?.order_id ??
    parentOf(payment.links, ORDER_LINK)
  );
}

export async function OrderOfCapture(
  client: PayPalClient,
  capture: string,
): Promise<string | undefined> {
  return OrderOf(
    await client.send(
      { method: "GET", path: `${CAPTURES}/${capture}` },
      IsCapture,
    ),
  );
}

/** Completes a refund with its payment, which PayPal names only through the capture refunded. */
export async function LoadRefund(
  client: PayPalClient,
  refund: PayPalRefund,
): Promise<Refund | undefined> {
  const capture = parentOf(refund.links, CAPTURE_LINK);
  const order = capture && (await OrderOfCapture(client, capture));
  return order ? ToRefund(refund, order) : undefined;
}

export async function RefundPayment(
  request: RefundRequest,
  idempotencyKey: string,
  provider?: string,
): Promise<Refund> {
  const { amount, metadata, payment, reason } = request;
  AssertPaymentId(payment, "payment");
  const { client } = GetAccount(provider);
  return Translating({ id: payment, entity: "payment" }, async () => {
    const order = await ReadOrder(client, payment);
    const [capture] = UnitOf(order).payments?.captures?.slice(-1) ?? [];
    if (!capture) {
      throw new InvalidPaymentStateError(
        `Payment ${payment} has no capture to refund`,
        ToPaymentStatus(order),
      );
    }
    const refund = await client.send(
      {
        method: "POST",
        path: `${CAPTURES}/${capture.id}/refund`,
        requestId: RequestId("refund", idempotencyKey),
        body: {
          amount: amount && ToMoney(amount),
          custom_id: WriteRefundRecord({ metadata, reason }),
        },
      },
      IsRefund,
    );
    return ToRefund(refund, payment);
  });
}

export async function GetRefund(
  id: string,
  provider?: string,
): Promise<Refund> {
  AssertPaymentId(id, "refund");
  const { client } = GetAccount(provider);
  return Translating({ id, entity: "refund" }, async () => {
    const path = `${REFUNDS}/${id}`;
    const refund = await client.send({ method: "GET", path }, IsRefund);
    const loaded = await LoadRefund(client, refund);
    if (!loaded) throw new PaymentNotFoundError(id, "refund");
    return loaded;
  });
}
