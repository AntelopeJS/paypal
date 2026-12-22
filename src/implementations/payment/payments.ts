import {
  type Amount,
  CustomerNotFoundError,
  InvalidPaymentStateError,
  type Payment,
  PaymentError,
  type PaymentRequest,
} from "@antelopejs/interface-payment";

import { type Account, AssertCustomer, GetAccount } from "./accounts";
import { SavedWallet, WalletApproval } from "./approval";
import { ReadPaymentToken } from "./customers";
import { Translating } from "./errors";
import { AssertMethodId, AssertPaymentId, RequestId } from "./ids";
import { ToPayment, ToPaymentStatus, UnitOf } from "./mapping";
import { ToAmount, ToMoney } from "./money";
import {
  CloseOrder,
  CompleteOrder,
  LoadOrder,
  OpenOrder,
  ReadOrder,
} from "./orders";
import type { OrderRecord } from "./record";
import {
  IsCapture,
  type PayPalAuthorization,
  type PayPalOrder,
} from "./resources";

const AUTHORIZATIONS = "/v2/payments/authorizations";
const CREATED = "CREATED";
const YES = "yes";

function assertConsistent(request: PaymentRequest): void {
  if (request.savePaymentMethod && request.offSession) {
    throw new PaymentError(
      "savePaymentMethod cannot be combined with offSession: PayPal saves an account only while its owner approves a payment",
    );
  }
  if (request.savePaymentMethod && request.paymentMethod) {
    throw new PaymentError(
      "savePaymentMethod cannot be combined with paymentMethod: a PayPal vault token is already saved, for the customer it belongs to",
    );
  }
  if (request.savePaymentMethod && !request.customer) {
    throw new PaymentError("savePaymentMethod requires a customer");
  }
  if (request.offSession && !request.paymentMethod) {
    throw new PaymentError(
      "An off-session payment needs a saved paymentMethod to charge",
    );
  }
}

function recordOf(request: PaymentRequest): OrderRecord {
  return {
    metadata: request.metadata,
    customer: request.customer,
    method: request.paymentMethod,
    offSession: request.offSession ? YES : undefined,
  };
}

function openForApproval(
  account: Account,
  request: PaymentRequest,
  idempotencyKey: string,
): Promise<PayPalOrder> {
  const { returnUrl } = request;
  if (!returnUrl) {
    throw new PaymentError(
      "A PayPal payment without a saved paymentMethod needs a returnUrl to bring the payer back to",
    );
  }
  return OpenOrder(
    account.client,
    {
      ...request,
      record: recordOf(request),
      paymentSource: WalletApproval({
        returnUrl,
        cancelUrl: returnUrl,
        saveFor: request.savePaymentMethod ? request.customer : undefined,
      }),
    },
    RequestId("payment", idempotencyKey),
  );
}

/** PayPal charges a vault token whoever the payment names, so a method of another customer is refused here. */
async function assertOwned(
  account: Account,
  method: string,
  customer: string | undefined,
): Promise<void> {
  if (!customer) return;
  const token = await Translating(
    { id: method, entity: "payment method" },
    () => ReadPaymentToken(account.client, method),
  );
  if (token.customer?.id !== customer) {
    throw new CustomerNotFoundError(method, "payment method");
  }
}

/**
 * Charges a saved method in two calls: the order first, then its capture or
 * authorization with the method. A refusal in a single call would leave no
 * order, so no identifier to read the failed payment by.
 *
 * A replayed key gets the first call's order in its latest state, and an order
 * already paid or refused is returned as it is.
 */
async function chargeSaved(
  account: Account,
  request: PaymentRequest,
  method: string,
  idempotencyKey: string,
): Promise<PayPalOrder> {
  AssertMethodId(method);
  await assertOwned(account, method, request.customer);
  const { client } = account;
  const order = await OpenOrder(
    client,
    { ...request, record: recordOf(request) },
    RequestId("payment", idempotencyKey),
  );
  const isUntouched =
    order.status === CREATED &&
    ["pending", "requires_action"].includes(ToPaymentStatus(order));
  if (!isUntouched) return order;
  return CompleteOrder(client, order, SavedWallet(method, !request.offSession));
}

export async function CreatePayment(
  request: PaymentRequest,
  idempotencyKey: string,
  provider?: string,
): Promise<Payment> {
  assertConsistent(request);
  const account = GetAccount(provider);
  const { customer, paymentMethod } = request;
  if (customer) AssertCustomer(account, customer);
  const subject = { id: "", entity: "payment" as const, method: paymentMethod };
  return Translating(subject, async () =>
    ToPayment(
      paymentMethod
        ? await chargeSaved(account, request, paymentMethod, idempotencyKey)
        : await openForApproval(account, request, idempotencyKey),
    ),
  );
}

/** Reads a payment, first completing it if the payer has approved it at PayPal. */
export async function GetPayment(
  id: string,
  provider?: string,
): Promise<Payment> {
  AssertPaymentId(id, "payment");
  const { client } = GetAccount(provider);
  return Translating({ id, entity: "payment" }, async () =>
    ToPayment(await LoadOrder(client, id)),
  );
}

function authorizationOf(order: PayPalOrder): PayPalAuthorization | undefined {
  return UnitOf(order).payments?.authorizations?.slice(-1)[0];
}

/** PayPal documents captures above the authorized amount for some accounts; the contract allows none. */
function assertWithin(amount: Amount, authorization: PayPalAuthorization) {
  if (!authorization.amount) return;
  const authorized = ToAmount(authorization.amount);
  if (
    amount.currency.toUpperCase() === authorized.currency &&
    amount.value <= authorized.value
  ) {
    return;
  }
  throw new InvalidPaymentStateError(
    `Cannot capture ${amount.value} ${amount.currency} of an authorization for ${authorized.value} ${authorized.currency}`,
    "authorized",
    "MAX_CAPTURE_AMOUNT_EXCEEDED",
  );
}

export async function CapturePayment(
  id: string,
  idempotencyKey: string,
  amount?: Amount,
  provider?: string,
): Promise<Payment> {
  AssertPaymentId(id, "payment");
  const { client } = GetAccount(provider);
  return Translating({ id, entity: "payment" }, async () => {
    const order = await LoadOrder(client, id);
    const authorization = authorizationOf(order);
    if (!authorization) {
      throw new InvalidPaymentStateError(
        `Payment ${id} holds no authorization to capture`,
        ToPaymentStatus(order),
      );
    }
    if (amount) assertWithin(amount, authorization);
    await client.send(
      {
        method: "POST",
        path: `${AUTHORIZATIONS}/${authorization.id}/capture`,
        requestId: RequestId("capture", idempotencyKey),
        body: {
          amount: amount && ToMoney(amount),
          final_capture: true,
        },
      },
      IsCapture,
    );
    return ToPayment(await ReadOrder(client, id));
  });
}

async function cancelUnpaid(
  account: Account,
  order: PayPalOrder,
): Promise<Payment> {
  const status = ToPaymentStatus(order);
  if (status === "canceled") return ToPayment(order);
  if (status === "failed" || status === "succeeded") {
    throw new InvalidPaymentStateError(
      `Payment ${order.id} is already ${status}`,
      status,
    );
  }
  return ToPayment(await CloseOrder(account.client, order, { canceled: YES }));
}

/**
 * Voids the authorization of an authorized payment. A payment nobody has paid
 * yet has nothing to void at PayPal: its order is closed instead, so this
 * module never completes it, even if the payer approves it afterwards.
 */
export async function CancelPayment(
  id: string,
  idempotencyKey: string,
  provider?: string,
): Promise<Payment> {
  AssertPaymentId(id, "payment");
  const account = GetAccount(provider);
  const { client } = account;
  return Translating({ id, entity: "payment" }, async () => {
    const order = await ReadOrder(client, id);
    const authorization = authorizationOf(order);
    if (!authorization) return cancelUnpaid(account, order);
    await client.execute({
      method: "POST",
      path: `${AUTHORIZATIONS}/${authorization.id}/void`,
      requestId: RequestId("void", idempotencyKey),
      body: {},
    });
    return ToPayment(await ReadOrder(client, id));
  });
}
