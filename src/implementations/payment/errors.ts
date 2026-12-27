import {
  type CustomerEntity,
  CustomerNotFoundError,
  InvalidPaymentStateError,
  type PaymentEntity,
  PaymentError,
  PaymentNotFoundError,
} from "@antelopejs/interface-payment";

import { PayPalApiError, PayPalTransportError } from "./http";

const NOT_FOUND = 404;

const STATE_ISSUES = new Set([
  "AUTHORIZATION_ALREADY_CAPTURED",
  "AUTHORIZATION_DENIED",
  "AUTHORIZATION_EXPIRED",
  "AUTHORIZATION_VOIDED",
  "CAPTURED_AMOUNT_FULLY_REFUNDED",
  "CAPTURE_FULLY_REFUNDED",
  "MAX_CAPTURE_AMOUNT_EXCEEDED",
  "MAX_CAPTURE_COUNT_EXCEEDED",
  "MAX_NUMBER_OF_REFUNDS_EXCEEDED",
  "ORDER_ALREADY_COMPLETED",
  "PENDING_CAPTURE",
  "PREVIOUSLY_CAPTURED",
  "PREVIOUSLY_VOIDED",
  "REFUND_AMOUNT_EXCEEDED",
]);

const METHOD_ISSUES = new Set(["INVALID_VAULT_ID", "TOKEN_ID_NOT_FOUND"]);

export interface Subject {
  id: string;
  entity: PaymentEntity | CustomerEntity;
  /** The payment method the call charges, when it is not `id`. */
  method?: string;
}

function notFound({ id, entity }: Subject, code: string): PaymentError {
  return entity === "customer" || entity === "payment method"
    ? new CustomerNotFoundError(id, entity, code)
    : new PaymentNotFoundError(id, entity, code);
}

function fromAnswer(error: PayPalApiError, subject: Subject): PaymentError {
  const code = error.issues[0] ?? error.errorName ?? String(error.status);
  if (error.issues.some((issue) => STATE_ISSUES.has(issue))) {
    return new InvalidPaymentStateError(error.message, undefined, code);
  }
  if (error.issues.some((issue) => METHOD_ISSUES.has(issue))) {
    return new CustomerNotFoundError(
      subject.method ?? subject.id,
      "payment method",
      code,
    );
  }
  if (error.status === NOT_FOUND) return notFound(subject, code);
  return new PaymentError(error.message, code);
}

/**
 * Translates what a PayPal call raises. No answer, a 401, a 409, a 429 and a
 * 5xx stay a plain {@link PaymentError}, which can be retried.
 */
export async function Translating<T>(
  subject: Subject,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (cause) {
    if (cause instanceof PayPalTransportError) {
      throw new PaymentError(cause.message, "unreachable");
    }
    if (cause instanceof PayPalApiError) throw fromAnswer(cause, subject);
    throw cause;
  }
}
