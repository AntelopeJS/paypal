import { createHash } from "node:crypto";
import {
  CustomerNotFoundError,
  type PaymentEntity,
  PaymentNotFoundError,
} from "@antelopejs/interface-payment";

const PAYMENT_ID = /^[A-Z0-9]{1,36}$/;
const CUSTOMER_ID = /^[0-9a-zA-Z_-]{1,22}$/;
const METHOD_ID = /^[0-9a-zA-Z_-]{1,36}$/;
const UUID_PARTS = /^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/;

/**
 * An identifier that cannot be one of PayPal's is reported as absent without
 * asking: the contract folds unparseable identifiers into not-found, and none
 * is ever put into a request path.
 */
export function AssertPaymentId(id: string, entity: PaymentEntity): void {
  if (!PAYMENT_ID.test(id)) throw new PaymentNotFoundError(id, entity);
}

export function AssertCustomerId(id: string): void {
  if (!CUSTOMER_ID.test(id)) throw new CustomerNotFoundError(id, "customer");
}

export function AssertMethodId(id: string): void {
  if (!METHOD_ID.test(id)) {
    throw new CustomerNotFoundError(id, "payment method");
  }
}

/**
 * The `PayPal-Request-Id` of a call: the operation and the caller's key, hashed
 * into a UUID. PayPal documents a limit of 38 characters, which a caller's key
 * may exceed, and wants an identifier unique to each kind of call.
 */
export function RequestId(operation: string, idempotencyKey: string): string {
  return createHash("sha256")
    .update(JSON.stringify([operation, idempotencyKey]))
    .digest("hex")
    .replace(UUID_PARTS, "$1-$2-$3-$4-$5");
}
