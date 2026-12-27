import assert from "node:assert/strict";
import {
  CreatePayment,
  DeleteCustomer,
  DetachPaymentMethod,
  GetCheckoutSession,
  GetCustomer,
  GetPayment,
  ListPaymentMethods,
} from "@antelopejs/interface-payment";

import { RETURN_URL } from "./constants";
import type { StandIn } from "./standin";
import {
  Charge,
  NewCustomer,
  OpenSession,
  RequireStandIn,
  SUITE_TIMEOUT,
  assertRefused,
  eur,
  key,
  reference,
} from "./support";

describe("[paypal] saved methods", function () {
  this.timeout(SUITE_TIMEOUT);
  let standIn: StandIn;

  before(function () {
    standIn = RequireStandIn(this);
  });

  it("saves the payer's account at checkout, charges it off-session, then forgets it", async () => {
    const customer = await NewCustomer();
    const { id } = await OpenSession({ customer, savePaymentMethod: true });
    assert.deepEqual(await ListPaymentMethods(customer), []);
    standIn.approve(id);
    assert.equal((await GetCheckoutSession(id)).status, "succeeded");

    const [method, ...others] = await ListPaymentMethods(customer);
    assert.deepEqual(others, []);
    assert.equal(method.type, "wallet");
    assert.equal(method.customer, customer);
    assert.equal(method.createdAt, 0, "PayPal gives no time");
    const saving = await GetPayment(id);
    assert.equal(saving.paymentMethod, method.id);
    assert.equal(saving.customer, customer);

    const charge = await Charge(method.id, { customer });
    assert.equal(charge.status, "succeeded");
    assert.equal(charge.customer, customer);

    await DetachPaymentMethod(method.id, key());
    assert.deepEqual(await ListPaymentMethods(customer), []);
    await assertRefused(Charge(method.id), "CustomerNotFoundError");
    await assertRefused(
      DetachPaymentMethod(method.id, key()),
      "CustomerNotFoundError",
    );
  });

  it("saves the account of a payer sent from CreatePayment", async () => {
    const customer = await NewCustomer();
    const payment = await CreatePayment(
      {
        amount: eur(1000),
        reference: reference(),
        customer,
        savePaymentMethod: true,
        returnUrl: RETURN_URL,
      },
      key(),
    );
    assert.equal(payment.status, "requires_action");
    assert.ok(payment.redirectUrl);
    standIn.approve(payment.id);
    const paid = await GetPayment(payment.id);
    const [method] = await ListPaymentMethods(customer);
    assert.equal(paid.status, "succeeded");
    assert.equal(paid.paymentMethod, method.id);
  });

  it("lists every method, past PayPal's page of five", async () => {
    const customer = await NewCustomer();
    const saved = Array.from({ length: 12 }, (_, index) =>
      standIn.saveMethod(customer, index === 7 ? { kind: "card" } : {}),
    );
    const listed = await ListPaymentMethods(customer);
    assert.deepEqual(
      listed.map(({ id }) => id),
      saved,
    );
    assert.deepEqual(listed[7].card, {
      brand: "VISA",
      last4: "1111",
      expiryMonth: 2,
      expiryYear: 2031,
    });
  });

  it("deletes a customer's methods with the customer", async () => {
    const customer = await NewCustomer();
    const methods = Array.from({ length: 6 }, () =>
      standIn.saveMethod(customer),
    );
    await DeleteCustomer(customer, key());
    await assertRefused(GetCustomer(customer), "CustomerNotFoundError");
    await assertRefused(Charge(methods[5]), "CustomerNotFoundError");
    await DeleteCustomer(customer, key());
  });

  it("deletes every method of a customer, past the 50 PayPal lists", async () => {
    const customer = await NewCustomer();
    const methods = Array.from({ length: 53 }, () =>
      standIn.saveMethod(customer),
    );
    await DeleteCustomer(customer, key());
    for (const method of methods.slice(-3)) {
      await assertRefused(Charge(method), "CustomerNotFoundError");
    }
  });

  it("knows no customer under an ID shorter than any of PayPal's", async () => {
    const before = standIn.calls.length;
    for (const call of [GetCustomer, ListPaymentMethods]) {
      await assertRefused(call("abc123"), "CustomerNotFoundError");
    }
    assert.equal(standIn.calls.length, before);
  });

  it("refuses to save a method it could not attach to anyone", async () => {
    await assertRefused(
      OpenSession({ savePaymentMethod: true }),
      "PaymentError",
    );
  });
});
