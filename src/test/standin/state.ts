import { randomBytes, randomInt } from "node:crypto";

import type { JsonObject, JsonValue } from "./json";

export interface SimMoney {
  currency: string;
  /** In the currency's smallest unit at PayPal, so sums stay exact. */
  units: number;
  decimals: number;
}

export interface SimPayment {
  id: string;
  status: string;
  amount: SimMoney;
  createdAt: string;
  customId?: string;
  /** Why the payment has its status, as `status_details.reason`. */
  reason?: string;
}

export interface SimRefund extends SimPayment {
  capture: string;
}

export interface SimToken {
  id: string;
  customer: string;
  /** The issue every charge of this token is refused with. */
  refusal?: string;
  /** What was saved, when it is not a PayPal wallet. */
  kind?: "apple_pay" | "card" | "venmo";
}

export interface SimOrder {
  id: string;
  intent: string;
  status: string;
  amount: SimMoney;
  referenceId: string;
  customId?: string;
  description?: string;
  createdAt: string;
  /** Present once the payer is to approve, or a saved method has paid. */
  hasSource: boolean;
  saveFor?: string;
  token?: SimToken;
  authorization?: SimPayment;
  captures: SimPayment[];
  refunds: SimRefund[];
  /** Past the time PayPal gives to complete it. */
  isExpired?: boolean;
  /** What the payer's approval leads to when the order is completed. */
  refusal?: string;
}

export interface SimEvent {
  type: string;
  order?: string;
  body: JsonObject;
}

/** An answer other than the usual success. */
export class SimError extends Error {
  constructor(
    readonly status: number,
    readonly body: JsonValue,
  ) {
    super(`The stand-in answers ${status}`);
  }
}

const UPPER = "ABCDEFGHJKLMNPRSTUVWXY0123456789";
const LOWER = "abcdefghjkmnpqrstuvwxyz0123456789";
const PAYMENT_ID_LENGTH = 17;
const TOKEN_ID_LENGTH = 16;
const CUSTOMER_DIGITS = 10;

function randomText(length: number, alphabet: string): string {
  return Array.from(
    randomBytes(length),
    (byte) => alphabet[byte % alphabet.length],
  ).join("");
}

/** An order, authorization, capture or refund ID, shaped as PayPal's examples are. */
export function NewPaymentId(): string {
  return randomText(PAYMENT_ID_LENGTH, UPPER);
}

export function NewTokenId(): string {
  return randomText(TOKEN_ID_LENGTH, LOWER);
}

export function NewCustomerId(): string {
  const digits = Array.from({ length: CUSTOMER_DIGITS }, () => randomInt(10));
  return `customer_${digits.join("")}`;
}

export class SimState {
  readonly orders = new Map<string, SimOrder>();
  readonly tokens = new Map<string, SimToken>();
  readonly events: SimEvent[] = [];
  /** How the next capture, or the next refund, turns out instead of `COMPLETED`. */
  nextCapture: { status: string; reason: string } | undefined;
  nextRefund: { status: string; reason: string } | undefined;
  baseUrl = "";

  timestamp(): string {
    return new Date().toISOString();
  }

  /** The order holding the payment `isIt` accepts, with that payment. */
  find<T extends SimPayment>(
    of: (order: SimOrder) => (T | undefined)[],
    id: string,
  ): { order: SimOrder; payment: T } | undefined {
    for (const order of this.orders.values()) {
      const payment = of(order).find((each) => each?.id === id);
      if (payment) return { order, payment };
    }
    return undefined;
  }
}
