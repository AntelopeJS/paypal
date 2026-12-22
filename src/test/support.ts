import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  type Amount,
  CreateCheckoutSession,
  type CheckoutSession,
  type CheckoutSessionRequest,
  CreateCustomer,
  CreatePayment,
  IsPaymentError,
  type Payment,
  type PaymentRequest,
} from "@antelopejs/interface-payment";

import { CANCEL_URL, RETURN_URL } from "./constants";
import { CurrentStandIn, type StandIn } from "./standin";

export const SUITE_TIMEOUT = 60_000;
const WAIT_TIMEOUT = 20_000;
const WAIT_INTERVAL = 100;

export function key(): string {
  return `paypal-suite-${randomUUID()}`;
}

export function reference(): string {
  return `suite-${randomUUID()}`;
}

export function eur(value: number): Amount {
  return { value, currency: "EUR" };
}

/** The stand-in, or a skip when the suite runs against the sandbox. */
export function RequireStandIn(context: Mocha.Context): StandIn {
  const standIn = CurrentStandIn();
  if (!standIn) context.skip();
  return standIn;
}

/** The suite's saved method, or a skip without one. */
export function RequireMethod(context: Mocha.Context): string {
  const method = process.env.ANTELOPE_PAYMENT_TEST_METHOD;
  if (!method) context.skip();
  return method;
}

export async function NewCustomer(): Promise<string> {
  return (await CreateCustomer({}, key())).id;
}

export function OpenSession(
  overrides: Partial<CheckoutSessionRequest> = {},
  idempotencyKey = key(),
): Promise<CheckoutSession> {
  return CreateCheckoutSession(
    {
      amount: eur(4200),
      reference: reference(),
      successUrl: RETURN_URL,
      cancelUrl: CANCEL_URL,
      ...overrides,
    },
    idempotencyKey,
  );
}

/** An off-session charge of 25.00 euros, unless `overrides` says otherwise. */
export function Charge(
  method: string,
  overrides: Partial<PaymentRequest> = {},
  idempotencyKey = key(),
): Promise<Payment> {
  return CreatePayment(
    {
      amount: eur(2500),
      reference: reference(),
      paymentMethod: method,
      offSession: true,
      ...overrides,
    },
    idempotencyKey,
  );
}

export async function WaitFor<T>(
  read: () => Promise<T>,
  isDone: (value: T) => boolean,
  label: string,
): Promise<T> {
  const deadline = Date.now() + WAIT_TIMEOUT;
  let value = await read();
  while (!isDone(value) && Date.now() < deadline) {
    await delay(WAIT_INTERVAL);
    value = await read();
  }
  assert.ok(isDone(value), `${label}: last seen ${JSON.stringify(value)}`);
  return value;
}

/** Asserts a call fails as something to try again: neither a refusal nor a not-found. */
export async function assertRetryable(
  call: Promise<unknown>,
  providerCode: string,
): Promise<void> {
  await assert.rejects(call, (cause: unknown) => {
    assert.ok(IsPaymentError(cause));
    assert.equal(cause.name, "PaymentError", cause.message);
    assert.equal(cause.providerCode, providerCode);
    return true;
  });
}

/** Asserts a call fails with the given error of the interface and PayPal's own code. */
export async function assertRefused(
  call: Promise<unknown>,
  name: string,
  providerCode?: string,
): Promise<void> {
  await assert.rejects(call, (cause: unknown) => {
    assert.ok(IsPaymentError(cause), String(cause));
    assert.equal(cause.name, name, cause.message);
    if (providerCode) assert.equal(cause.providerCode, providerCode);
    return true;
  });
}
