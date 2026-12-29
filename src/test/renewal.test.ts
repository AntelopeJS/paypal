import assert from "node:assert/strict";
import {
  GetCheckoutSession,
  GetPayment,
  ListPaymentMethods,
} from "@antelopejs/interface-payment";
import { SUBSCRIPTION_METADATA_KEY } from "@antelopejs/interface-subscriptions";

import { Subscriptions } from "./probe";
import { At } from "./standin/json";
import {
  NewCustomer,
  OpenSession,
  RequireStandIn,
  SUITE_TIMEOUT,
  WaitFor,
  key,
  reference,
} from "./support";

const PERIOD = { value: 1900, currency: "EUR" };
const ANCHOR_DELAY_MS = 1000;
const SECOND_MS = 1000;

function wholeSecondsFromNow(ms: number): number {
  return Math.ceil((Date.now() + ms) / SECOND_MS) * SECOND_MS;
}

describe("[paypal] subscriptions from payment-subscriptions", function () {
  this.timeout(SUITE_TIMEOUT);

  it("renews off-session on the account the payer saved at checkout", async function () {
    const standIn = RequireStandIn(this);
    const customer = await NewCustomer();
    const { id } = await OpenSession({ customer, savePaymentMethod: true });
    standIn.approve(id);
    await GetCheckoutSession(id);
    const [method] = await ListPaymentMethods(customer);

    const { CreateSubscription, GetSubscription } = Subscriptions();
    const subscription = await CreateSubscription(
      {
        reference: reference(),
        customer,
        paymentMethod: method.id,
        amount: PERIOD,
        interval: "month",
        billingAnchor: wholeSecondsFromNow(ANCHOR_DELAY_MS),
      },
      key(),
    );
    const renewed = await WaitFor(
      () => GetSubscription(subscription.id),
      ({ latestPayment }) => latestPayment !== undefined,
      "the renewal clock charges at the anchor with nobody calling",
    );
    const charge = await GetPayment(renewed.latestPayment ?? "");
    assert.equal(charge.status, "succeeded");
    assert.deepEqual(charge.amountCaptured, PERIOD);
    assert.equal(charge.customer, customer);
    assert.equal(charge.paymentMethod, method.id);
    assert.equal(charge.metadata?.[SUBSCRIPTION_METADATA_KEY], subscription.id);

    const [sent, ...more] = standIn
      .callsTo("POST", /\/orders\/[^/]+\/capture$/)
      .filter(
        ({ body }) =>
          At(body, "payment_source", "paypal", "vault_id") === method.id,
      );
    assert.equal(more.length, 0, "one period, one charge");
    assert.deepEqual(sent.body, {
      payment_source: {
        paypal: {
          vault_id: method.id,
          stored_credential: {
            payment_initiator: "MERCHANT",
            usage: "SUBSEQUENT",
          },
        },
      },
    });
  });
});
