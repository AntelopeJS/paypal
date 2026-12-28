import {
  type Amount,
  type Payment,
  PaymentError,
  type PaymentFailure,
  type PaymentFailureCode,
  type PaymentStatus,
  type Refund,
  type RefundStatus,
} from "@antelopejs/interface-payment";

import { LookUp } from "./lookup";
import { ToAmount } from "./money";
import { type OrderRecord, ReadOrderRecord, ReadRefundRecord } from "./record";
import type {
  PayPalLink,
  PayPalMoney,
  PayPalOrder,
  PayPalPurchaseUnit,
  PayPalRefund,
} from "./resources";

export const CAPTURED = new Set([
  "COMPLETED",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
]);
export const VOIDED = "VOIDED";
const APPROVAL_LINKS = new Set(["approve", "payer-action"]);

const STATUS_BY_AUTHORIZATION = {
  CAPTURED: "succeeded",
  CREATED: "authorized",
  DENIED: "failed",
  PARTIALLY_CAPTURED: "succeeded",
  PENDING: "pending",
  VOIDED: "canceled",
} satisfies Record<string, PaymentStatus>;

const STATUS_BY_ORDER = {
  APPROVED: "pending",
  CREATED: "requires_action",
  PAYER_ACTION_REQUIRED: "requires_action",
} satisfies Record<string, PaymentStatus>;

/**
 * The issues with which PayPal refuses a payment for the payer, their funding
 * or its risk. Any other issue is a fault of the call and is thrown.
 */
const FAILURE_BY_REFUSAL = {
  AGREEMENT_ALREADY_CANCELLED: "declined",
  COMPLIANCE_VIOLATION: "declined",
  CONTINGENCY_NOT_SUCCESSFUL: "authentication_failed",
  DOMESTIC_TRANSACTION_REQUIRED: "declined",
  INSTRUMENT_DECLINED: "declined",
  MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED: "declined",
  PAYEE_BLOCKED_TRANSACTION: "declined",
  PAYER_ACCOUNT_LOCKED_OR_CLOSED: "declined",
  PAYER_ACCOUNT_RESTRICTED: "declined",
  PAYER_ACTION_REQUIRED: "authentication_failed",
  PAYER_CANNOT_PAY: "declined",
  PAYMENT_DENIED: "declined",
  REDIRECT_PAYER_FOR_ALTERNATE_FUNDING: "declined",
  REFERENCED_CARD_EXPIRED: "expired_card",
  TRANSACTION_BLOCKED_BY_PAYEE: "declined",
  TRANSACTION_LIMIT_EXCEEDED: "declined",
  TRANSACTION_RECEIVING_LIMIT_EXCEEDED: "declined",
  TRANSACTION_REFUSED: "declined",
} satisfies Record<string, PaymentFailureCode>;

const STATUS_BY_REFUND = {
  CANCELLED: "failed",
  COMPLETED: "succeeded",
  FAILED: "failed",
  PENDING: "pending",
} satisfies Record<string, RefundStatus>;

export function IsRefusal(issue: string): boolean {
  return LookUp(FAILURE_BY_REFUSAL, issue) !== undefined;
}

export function ReadTimestamp(timestamp = ""): number | undefined {
  const time = Date.parse(timestamp);
  return Number.isNaN(time) ? undefined : time;
}

export function ToEpochMillis(timestamp: string | undefined): number {
  return ReadTimestamp(timestamp) ?? Date.now();
}

/** This module gives every order exactly one purchase unit. */
export function UnitOf(order: PayPalOrder): PayPalPurchaseUnit {
  return order.purchase_units?.[0] ?? {};
}

export function RecordOfOrder(order: PayPalOrder): OrderRecord | undefined {
  return ReadOrderRecord(UnitOf(order).custom_id);
}

export function ApprovalLink(links: PayPalLink[]): string | undefined {
  return links.find(({ rel }) => APPROVAL_LINKS.has(rel))?.href;
}

export function HasPayments(order: PayPalOrder): boolean {
  const { captures = [], authorizations = [] } = UnitOf(order).payments ?? {};
  return captures.length + authorizations.length > 0;
}

/**
 * PayPal voids the uncaptured part of an authorization, so a capture outranks
 * it.
 */
export function ToPaymentStatus(order: PayPalOrder): PaymentStatus {
  const { captures = [], authorizations = [] } = UnitOf(order).payments ?? {};
  if (captures.some(({ status }) => CAPTURED.has(status))) return "succeeded";
  if (captures.some(({ status }) => status === "PENDING")) return "pending";
  const [authorization] = authorizations.slice(-1);
  if (authorization) {
    return LookUp(STATUS_BY_AUTHORIZATION, authorization.status) ?? "pending";
  }
  const record = RecordOfOrder(order);
  if (captures.length > 0 || record?.refusal) return "failed";
  if (record?.canceled || order.status === VOIDED) return "canceled";
  if (record?.offSession) return "pending";
  return LookUp(STATUS_BY_ORDER, order.status) ?? "pending";
}

function failureOf(order: PayPalOrder): PaymentFailure {
  const { captures = [], authorizations = [] } = UnitOf(order).payments ?? {};
  const [attempt] = [...authorizations, ...captures].slice(-1);
  const [capture] = captures.slice(-1);
  const issue =
    RecordOfOrder(order)?.refusal ??
    capture?.status_details?.reason ??
    attempt?.status ??
    order.status;
  return {
    code: LookUp(FAILURE_BY_REFUSAL, issue) ?? "declined",
    message: `PayPal refused the payment: ${issue}`,
    providerCode: issue,
  };
}

function total(parts: { amount?: PayPalMoney }[], currency: string): Amount {
  const value = parts.reduce(
    (sum, { amount }) => sum + (amount ? ToAmount(amount).value : 0),
    0,
  );
  return { value, currency };
}

/** A reference as it goes in `reference_id`, which a PATCH quotes in its path. */
export function WriteReference(reference: string): string {
  return encodeURIComponent(reference).replace(/['~]/g, (character) =>
    character === "'" ? "%27" : "%7E",
  );
}

function referenceOf(order: PayPalOrder): string {
  const reference = UnitOf(order).reference_id ?? "";
  return RecordOfOrder(order) ? decodeURIComponent(reference) : reference;
}

function redirectOf(order: PayPalOrder): string {
  const url = ApprovalLink(order.links ?? []);
  if (!url) {
    throw new PaymentError(
      `Payment ${order.id} needs the payer but PayPal gave no link to send them to`,
    );
  }
  return url;
}

function amountsOf(
  order: PayPalOrder,
): Pick<Payment, "amount" | "amountCaptured" | "amountRefunded"> {
  const unit = UnitOf(order);
  if (!unit.amount) {
    throw new PaymentError(`PayPal gave no amount for order ${order.id}`);
  }
  const { captures = [], refunds = [] } = unit.payments ?? {};
  const amount = ToAmount(unit.amount);
  const captured = captures.filter(({ status }) => CAPTURED.has(status));
  const refunded = refunds.filter(({ status }) => status === "COMPLETED");
  return {
    amount,
    amountCaptured: total(captured, amount.currency),
    amountRefunded: total(refunded, amount.currency),
  };
}

export function ToPayment(order: PayPalOrder): Payment {
  const record = RecordOfOrder(order);
  const vault = order.payment_source?.paypal?.attributes?.vault;
  const status = ToPaymentStatus(order);
  const payment: Payment = {
    id: order.id,
    ...amountsOf(order),
    status,
    reference: referenceOf(order),
    createdAt: ToEpochMillis(order.create_time),
  };
  const customer = vault?.customer?.id ?? record?.customer;
  const method = vault?.id ?? record?.method;
  if (customer) payment.customer = customer;
  if (method) payment.paymentMethod = method;
  if (status === "requires_action") payment.redirectUrl = redirectOf(order);
  if (status === "failed") payment.failure = failureOf(order);
  if (record?.metadata) payment.metadata = record.metadata;
  return payment;
}

export function ToRefund(refund: PayPalRefund, payment: string): Refund {
  const { metadata } = ReadRefundRecord(refund.custom_id);
  const status = LookUp(STATUS_BY_REFUND, refund.status) ?? "pending";
  const normalised: Refund = {
    id: refund.id,
    payment,
    amount: ToAmount(refund.amount),
    status,
    createdAt: ToEpochMillis(refund.create_time),
  };
  if (status === "failed") {
    const reason = refund.status_details?.reason ?? refund.status;
    normalised.failure = {
      code: "processing_error",
      message: `PayPal did not complete the refund: ${reason}`,
      providerCode: reason,
    };
  }
  if (metadata) normalised.metadata = metadata;
  return normalised;
}
