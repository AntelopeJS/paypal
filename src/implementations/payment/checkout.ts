import {
  type CheckoutSession,
  type CheckoutSessionRequest,
  PaymentError,
} from "@antelopejs/interface-payment";

import { AssertCustomer, GetAccount } from "./accounts";
import { WalletApproval } from "./approval";
import { Translating } from "./errors";
import { AssertPaymentId, RequestId } from "./ids";
import { ApprovalLink, ToEpochMillis, ToPaymentStatus } from "./mapping";
import { LoadOrder, OpenOrder } from "./orders";
import type { PayPalOrder } from "./resources";

const ENTITY = "checkout session" as const;
const REQUIRES_ACTION = "requires_action";
/** PayPal's default; an account manager can extend it. */
const APPROVAL_WINDOW_MS = 6 * 60 * 60 * 1000;

/** A session is its order, so it is also its payment. */
function toSession(order: PayPalOrder): CheckoutSession {
  const session: CheckoutSession = {
    id: order.id,
    redirectUrl: ApprovalLink(order.links ?? []) ?? "",
    status: ToPaymentStatus(order),
    payment: order.id,
  };
  if (session.status === REQUIRES_ACTION) {
    session.expiresAt = ToEpochMillis(order.create_time) + APPROVAL_WINDOW_MS;
  }
  return session;
}

export async function CreateCheckoutSession(
  request: CheckoutSessionRequest,
  idempotencyKey: string,
  provider?: string,
): Promise<CheckoutSession> {
  const { customer, savePaymentMethod } = request;
  if (savePaymentMethod && !customer) {
    throw new PaymentError("savePaymentMethod requires a customer");
  }
  const account = GetAccount(provider);
  if (customer) AssertCustomer(account, customer);
  return Translating({ id: "", entity: ENTITY }, async () =>
    toSession(
      await OpenOrder(
        account.client,
        {
          ...request,
          record: { metadata: request.metadata, customer },
          paymentSource: WalletApproval({
            returnUrl: request.successUrl,
            cancelUrl: request.cancelUrl,
            locale: request.locale,
            saveFor: savePaymentMethod ? customer : undefined,
          }),
        },
        RequestId("session", idempotencyKey),
      ),
    ),
  );
}

/** Reads a session, first completing its payment if the payer has approved it. */
export async function GetCheckoutSession(
  id: string,
  provider?: string,
): Promise<CheckoutSession> {
  AssertPaymentId(id, ENTITY);
  const { client } = GetAccount(provider);
  return Translating({ id, entity: ENTITY }, async () =>
    toSession(await LoadOrder(client, id)),
  );
}
