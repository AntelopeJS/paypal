import { createHash } from "node:crypto";
import {
  CustomerNotFoundError,
  type PaymentEntity,
  PaymentNotFoundError,
  WebhookVerificationError,
} from "@antelopejs/interface-payment";

const PAYMENT_ID = /^[A-Z0-9]{1,36}$/;
const CUSTOMER_ID = /^[0-9a-zA-Z_-]{1,22}$/;
const METHOD_ID = /^[0-9a-zA-Z_-]{1,36}$/;
const EVENT_ID = /^[0-9a-zA-Z-]{1,50}$/;
const UUID_PARTS = /^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/;

/**
 * An identifier PayPal cannot have issued is not found, and never reaches a
 * request path.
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

export function AssertEventId(id: string): void {
  if (!EVENT_ID.test(id)) {
    throw new WebhookVerificationError("The delivery names no PayPal event");
  }
}

/**
 * PayPal limits `PayPal-Request-Id` to 38 characters, unique per kind of call,
 * so the operation and the caller's key are hashed into a UUID.
 */
export function RequestId(operation: string, idempotencyKey: string): string {
  return createHash("sha256")
    .update(JSON.stringify([operation, idempotencyKey]))
    .digest("hex")
    .replace(UUID_PARTS, "$1-$2-$3-$4-$5");
}
