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

/** 422 issues meaning the payment's state or balance rules the call out. */
const STATE_ISSUES = new Set([
  "AUTHORIZATION_ALREADY_CAPTURED",
  "AUTHORIZATION_DENIED",
  "AUTHORIZATION_EXPIRED",
  "AUTHORIZATION_VOIDED",
  "CAPTURE_FULLY_REFUNDED",
  "MAX_CAPTURE_AMOUNT_EXCEEDED",
  "MAX_NUMBER_OF_REFUNDS_EXCEEDED",
  "ORDER_ALREADY_COMPLETED",
  "PENDING_CAPTURE",
  "PREVIOUSLY_CAPTURED",
  "PREVIOUSLY_VOIDED",
  "REFUND_AMOUNT_EXCEEDED",
]);

const METHOD_ISSUES = new Set(["INVALID_VAULT_ID", "TOKEN_ID_NOT_FOUND"]);

/** What a call was made against, for the not-found error it may become. */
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
 * Runs a PayPal call, translating what it raises into the interface's errors.
 *
 * Only an answer PayPal gave can become a not-found or a state error. A call
 * that got no answer, a 401, a 409, a 429 or a 5xx stays a plain
 * {@link PaymentError}: each can be retried, and reporting one as a refusal
 * would turn an outage into a permanent answer.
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
