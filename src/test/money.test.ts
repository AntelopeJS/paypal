import assert from "node:assert/strict";
import {
  type Amount,
  GetPayment,
  RefundPayment,
} from "@antelopejs/interface-payment";

import type { StandIn } from "./standin";
import { At } from "./standin/json";
import {
  Charge,
  RequireMethod,
  RequireStandIn,
  SUITE_TIMEOUT,
  assertRefused,
  key,
} from "./support";

describe("[paypal] currencies", function () {
  this.timeout(SUITE_TIMEOUT);
  let standIn: StandIn;
  let method: string;

  before(function () {
    standIn = RequireStandIn(this);
    method = RequireMethod(this);
  });

  function lastAmountSent() {
    const order = standIn.callsTo("POST", /\/orders$/).pop();
    return At(order?.body, "purchase_units", "0", "amount");
  }

  const charged: { amount: Amount; value: string }[] = [
    { amount: { value: 5, currency: "EUR" }, value: "0.05" },
    { amount: { value: 1999, currency: "usd" }, value: "19.99" },
    { amount: { value: 1500, currency: "JPY" }, value: "1500" },
    { amount: { value: 150_000, currency: "HUF" }, value: "1500" },
    { amount: { value: 40_000, currency: "TWD" }, value: "400" },
  ];
  for (const { amount, value } of charged) {
    const currency_code = amount.currency.toUpperCase();
    it(`charges ${amount.value} minor units of ${amount.currency} as "${value}"`, async () => {
      const { id } = await Charge(method, { amount });
      assert.deepEqual(lastAmountSent(), { currency_code, value });
      const minor = { value: amount.value, currency: currency_code };
      const payment = await GetPayment(id);
      assert.deepEqual(payment.amount, minor);
      assert.deepEqual(payment.amountCaptured, minor);
    });
  }

  it("refunds part of a zero-decimal payment in whole units", async () => {
    const amount = { value: 1500, currency: "JPY" };
    const { id } = await Charge(method, { amount });
    const part = { value: 499, currency: "JPY" };
    const refund = await RefundPayment({ payment: id, amount: part }, key());
    assert.deepEqual(refund.amount, part);
    const sent = standIn.callsTo("POST", /refund$/).pop();
    assert.deepEqual(sent?.body.amount, { currency_code: "JPY", value: "499" });
  });

  it("writes a three-decimal currency in thousandths, which PayPal then refuses", async () => {
    const amount = { value: 1234, currency: "KWD" };
    await assertRefused(
      Charge(method, { amount }),
      "PaymentError",
      "CURRENCY_NOT_SUPPORTED",
    );
    assert.deepEqual(lastAmountSent(), {
      currency_code: "KWD",
      value: "1.234",
    });
  });

  it("refuses a fraction of a forint or a Taiwan dollar rather than round it", async () => {
    const before = standIn.calls.length;
    for (const currency of ["HUF", "TWD"]) {
      await assertRefused(
        Charge(method, { amount: { value: 150_050, currency } }),
        "PaymentError",
        "DECIMALS_NOT_SUPPORTED",
      );
    }
    assert.equal(standIn.calls.length, before);
  });
});
