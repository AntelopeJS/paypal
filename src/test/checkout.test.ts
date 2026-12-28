import assert from "node:assert/strict";
import {
  CancelPayment,
  CapturePayment,
  GetCheckoutSession,
  GetPayment,
  VerifyWebhook,
} from "@antelopejs/interface-payment";

import { CANCEL_URL, RETURN_URL, TEST_WEBHOOK_ID } from "./constants";
import type { StandIn } from "./standin";
import undatedOrder from "./standin/fixtures/order-created.json";
import { At } from "./standin/json";
import {
  OpenSession,
  RequireStandIn,
  assertRefused,
  eur,
  key,
} from "./support";

const APPROVED = "CHECKOUT.ORDER.APPROVED";
const REVERSED = "CHECKOUT.PAYMENT-APPROVAL.REVERSED";
const HOUR_MS = 60 * 60 * 1000;

function completionsOf(standIn: StandIn, order: string): number {
  return standIn.callsTo("POST", new RegExp(`/${order}/(authorize|capture)$`))
    .length;
}

let standIn: StandIn;

function useStandIn(this: Mocha.Context): void {
  standIn = RequireStandIn(this);
}

describe("[paypal] completing an approved order", () => {
  before(useStandIn);

  it("sends the payer to PayPal for six hours, with both return URLs", async () => {
    const before = Date.now();
    const session = await OpenSession({ locale: "fr-CA" });
    assert.equal(session.status, "requires_action");
    assert.match(session.redirectUrl, /^https:\/\/www\.sandbox\.paypal\.com\//);
    const lasts = (session.expiresAt ?? 0) - before;
    assert.ok(Math.abs(lasts - 6 * HOUR_MS) < HOUR_MS / 60);
    const later = await GetCheckoutSession(session.id);
    assert.equal(later.expiresAt, session.expiresAt);
    const sent = standIn.callsTo("POST", /\/orders$/).pop()?.body;
    assert.deepEqual(
      At(sent, "payment_source", "paypal", "experience_context"),
      {
        return_url: RETURN_URL,
        cancel_url: CANCEL_URL,
        user_action: "PAY_NOW",
        locale: "fr-CA",
      },
    );
  });

  it("does not push the expiry back on a read that gives no creation time", async () => {
    const undated = {
      kind: "status",
      status: 200,
      body: undatedOrder,
    } as const;
    standIn.injectFault({ ...undated, on: /\/orders$/ });
    const before = Date.now();
    const { id, expiresAt = 0 } = await OpenSession();
    assert.ok(Math.abs(expiresAt - before - 6 * HOUR_MS) < HOUR_MS / 60);

    standIn.injectFault({ ...undated, on: new RegExp(`/orders/${id}$`) });
    const later = await GetCheckoutSession(id);
    assert.equal(later.status, "requires_action");
    assert.equal(later.expiresAt, undefined);
  });

  for (const { locale, sent } of [
    { locale: "de", sent: "de-DE" },
    { locale: "nb", sent: "no-NO" },
    { locale: "pt-BR", sent: "pt-BR" },
    { locale: "bg", sent: undefined },
    { locale: "auto", sent: undefined },
  ] as const) {
    it(`asks for PayPal's page in ${sent ?? "the payer's own language"} for ${locale}`, async () => {
      await OpenSession({ locale });
      const body = standIn.callsTo("POST", /\/orders$/).pop()?.body;
      const context = ["payment_source", "paypal", "experience_context"];
      assert.equal(At(body, ...context, "locale"), sent);
    });
  }

  it("captures a payer who closed the tab, from PayPal's webhook alone", async () => {
    const { id } = await OpenSession();
    standIn.approve(id);

    const silent = await VerifyWebhook(
      standIn.deliver(id, APPROVED, TEST_WEBHOOK_ID),
    );
    assert.equal(silent, undefined, "the capture has a webhook of its own");
    assert.equal(completionsOf(standIn, id), 1);

    const event = await VerifyWebhook(
      standIn.deliver(id, "PAYMENT.CAPTURE.COMPLETED", TEST_WEBHOOK_ID),
    );
    assert.equal(event?.type, "payment.succeeded");
    assert.equal(event.payment?.id, id);
    assert.deepEqual(event.payment?.amountCaptured, eur(4200));
  });

  it("captures when the payer comes back before the webhook", async () => {
    const { id } = await OpenSession();
    standIn.approve(id);
    const session = await GetCheckoutSession(id);
    assert.equal(session.status, "succeeded");
    assert.equal(session.payment, id);
  });

  it("captures once when the return, the webhook and a second webhook race", async () => {
    const { id } = await OpenSession();
    standIn.approve(id);
    const delivery = standIn.deliver(id, APPROVED, TEST_WEBHOOK_ID);
    const [session] = await Promise.all([
      GetCheckoutSession(id),
      VerifyWebhook(delivery),
      VerifyWebhook(delivery),
      GetPayment(id),
    ]);
    assert.equal(session.status, "succeeded");
    assert.equal((await GetPayment(id)).amountCaptured.value, 4200);
    assert.equal(standIn.eventsOf(id).length, 2, "one approval, one capture");
  });

  it("captures on the next try when the first capture got no answer", async () => {
    const { id } = await OpenSession();
    standIn.approve(id);
    const delivery = standIn.deliver(id, APPROVED, TEST_WEBHOOK_ID);
    standIn.injectFault({ kind: "drop", on: /\/capture$/ });
    await assertRefused(VerifyWebhook(delivery), "PaymentError", "unreachable");

    assert.equal(await VerifyWebhook(delivery), undefined);
    assert.equal((await GetPayment(id)).status, "succeeded");
  });

  it("does not pay twice when PayPal captured and its answer was lost", async () => {
    const { id } = await OpenSession();
    standIn.approve(id);
    standIn.injectFault({ kind: "lose", on: /\/capture$/ });
    await assertRefused(GetCheckoutSession(id), "PaymentError", "unreachable");

    const payment = await GetPayment(id);
    assert.equal(payment.status, "succeeded");
    assert.equal(payment.amountCaptured.value, 4200);
    assert.equal(completionsOf(standIn, id), 1);
  });

  it("holds an authorize-only session until it is captured", async () => {
    const { id } = await OpenSession({ authorizeOnly: true });
    standIn.approve(id);
    assert.equal((await GetCheckoutSession(id)).status, "authorized");
    const captured = await CapturePayment(id, key());
    assert.equal(captured.status, "succeeded");
  });

  it("authorizes and captures an approved payment in one CapturePayment", async () => {
    const { id } = await OpenSession({ authorizeOnly: true });
    standIn.approve(id);
    const captured = await CapturePayment(id, key(), eur(4000));
    assert.deepEqual(captured.amountCaptured, eur(4000));
  });
});

describe("[paypal] an approved order that is not paid", () => {
  before(useStandIn);

  it("reports a refusal from the approval webhook, and never tries again", async () => {
    const { id } = await OpenSession();
    standIn.approve(id, "TRANSACTION_REFUSED");
    const delivery = standIn.deliver(id, APPROVED, TEST_WEBHOOK_ID);
    const event = await VerifyWebhook(delivery);
    assert.equal(event?.type, "payment.failed");
    assert.equal(event.payment?.failure?.code, "declined");
    assert.equal(event.payment?.failure?.providerCode, "TRANSACTION_REFUSED");

    assert.equal((await VerifyWebhook(delivery))?.id, event.id);
    assert.equal((await GetCheckoutSession(id)).status, "failed");
    assert.equal(completionsOf(standIn, id), 1);
  });

  it("sends the payer back when their bank asks for them", async () => {
    const { id, redirectUrl } = await OpenSession();
    standIn.approve(id, "PAYER_ACTION_REQUIRED");
    const again = await GetCheckoutSession(id);
    assert.equal(again.status, "requires_action");
    assert.equal(again.redirectUrl, redirectUrl);

    standIn.approve(id);
    assert.equal((await GetCheckoutSession(id)).status, "succeeded");
  });

  it("reports an approval that came too late to complete as payment.canceled", async () => {
    const { id } = await OpenSession({ authorizeOnly: true });
    standIn.approve(id);
    standIn.expire(id);
    const delivery = standIn.deliver(id, APPROVED, TEST_WEBHOOK_ID);
    const event = await VerifyWebhook(delivery);
    assert.equal(event?.type, "payment.canceled");
    assert.equal((await GetCheckoutSession(id)).status, "canceled");
    await assertRefused(CapturePayment(id, key()), "InvalidPaymentStateError");
  });

  it("reports an approval PayPal gave up on as payment.canceled", async () => {
    const { id } = await OpenSession();
    standIn.approve(id);
    standIn.reverse(id);
    const event = await VerifyWebhook(
      standIn.deliver(id, REVERSED, TEST_WEBHOOK_ID),
    );
    assert.equal(event?.type, "payment.canceled");
    assert.deepEqual(event.payment, await GetPayment(id));
    assert.equal(event.payment?.status, "canceled");
  });

  it("never captures a payment canceled before the payer approved it", async () => {
    const { id } = await OpenSession();
    assert.equal((await CancelPayment(id, key())).status, "canceled");
    standIn.approve(id);
    const delivery = standIn.deliver(id, APPROVED, TEST_WEBHOOK_ID);
    assert.equal(await VerifyWebhook(delivery), undefined);
    assert.equal((await GetPayment(id)).status, "canceled");
    assert.equal(completionsOf(standIn, id), 0);
  });

  it("opens one order for concurrent calls with the same key", async () => {
    const idempotencyKey = key();
    const [first, second] = await Promise.all([
      OpenSession({}, idempotencyKey),
      OpenSession({}, idempotencyKey),
    ]);
    assert.equal(first.id, second.id);
  });
});
