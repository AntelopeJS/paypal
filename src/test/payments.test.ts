import assert from "node:assert/strict";
import {
  CancelPayment,
  CapturePayment,
  GetPayment,
  GetRefund,
  type Payment,
  RefundPayment,
} from "@antelopejs/interface-payment";

import type { StandIn } from "./standin";
import { At } from "./standin/json";
import {
  Charge,
  RequireMethod,
  RequireStandIn,
  assertRefused,
  eur,
  key,
  reference,
} from "./support";

const CHARGES = /\/orders\/[^/]+\/(authorize|capture)$/;
const REQUEST_ID_LIMIT = 38;

let standIn: StandIn;
let method: string;

function useStandIn(this: Mocha.Context): void {
  standIn = RequireStandIn(this);
  method = RequireMethod(this);
}

function declinedBy(refusal: string): string {
  return standIn.saveMethod("customer_0000000002", { refusal });
}

function refuseNext(on: RegExp, issue: string): void {
  const body = { name: "UNPROCESSABLE_ENTITY", details: [{ issue }] };
  standIn.injectFault({ kind: "status", status: 422, body, on });
}

function ordersOpened(ownReference: string): number {
  const path = ["purchase_units", "0", "reference_id"];
  return standIn
    .callsTo("POST", /\/orders$/)
    .filter(
      ({ body, isReplay }) => !isReplay && At(body, ...path) === ownReference,
    ).length;
}

describe("[paypal] charging a saved method", () => {
  before(useStandIn);

  it("declares an off-session charge as the merchant's, on the vaulted method", async () => {
    const payment = await Charge(method);
    assert.equal(payment.status, "succeeded");
    assert.equal(payment.paymentMethod, method);
    assert.deepEqual(standIn.callsTo("POST", CHARGES).pop()?.body, {
      payment_source: {
        paypal: {
          vault_id: method,
          stored_credential: {
            payment_initiator: "MERCHANT",
            usage: "SUBSEQUENT",
          },
        },
      },
    });
  });

  it("declares a charge with the payer present as the customer's", async () => {
    await Charge(method, { offSession: undefined });
    const sent = standIn.callsTo("POST", CHARGES).pop()?.body;
    const credential = ["payment_source", "paypal", "stored_credential"];
    assert.equal(At(sent, ...credential, "payment_initiator"), "CUSTOMER");
  });

  for (const { kind, offSession, credential } of [
    {
      kind: "card",
      offSession: true,
      credential: {
        payment_initiator: "MERCHANT",
        payment_type: "UNSCHEDULED",
      },
    },
    {
      kind: "card",
      offSession: undefined,
      credential: { payment_initiator: "CUSTOMER", payment_type: "ONE_TIME" },
    },
    {
      kind: "apple_pay",
      offSession: true,
      credential: {
        payment_initiator: "MERCHANT",
        payment_type: "UNSCHEDULED",
      },
    },
    { kind: "venmo", offSession: true, credential: undefined },
  ] as const) {
    it(`charges a saved ${kind} as one, ${offSession ? "off-session" : "with the payer present"}`, async () => {
      const saved = standIn.saveMethod("customer_0000000003", { kind });
      const payment = await Charge(saved, { offSession });
      assert.equal(payment.status, "succeeded");
      const stored_credential = credential && {
        ...credential,
        usage: "SUBSEQUENT",
      };
      const sent = standIn.callsTo("POST", CHARGES).pop()?.body;
      assert.deepEqual(sent, {
        payment_source: {
          [kind]: stored_credential
            ? { vault_id: saved, stored_credential }
            : { vault_id: saved },
        },
      });
    });
  }

  it("returns a decline as a failed payment that can be read back", async () => {
    const payment = await Charge(declinedBy("INSTRUMENT_DECLINED"));
    assert.equal(payment.status, "failed");
    assert.equal(payment.failure?.code, "declined");
    assert.equal(payment.failure?.providerCode, "INSTRUMENT_DECLINED");
    assert.equal(payment.amountCaptured.value, 0);
    assert.deepEqual(await GetPayment(payment.id), payment);
  });

  for (const issue of [
    "PAYER_ACCOUNT_LOCKED_OR_CLOSED",
    "PAYER_ACCOUNT_RESTRICTED",
  ]) {
    it(`returns ${issue} as a failed payment`, async () => {
      const payment = await Charge(declinedBy(issue));
      assert.equal(payment.status, "failed");
      assert.equal(payment.failure?.code, "declined");
      assert.equal(payment.failure?.providerCode, issue);
    });
  }

  it("fails an off-session charge that needs the payer, as nobody can be sent", async () => {
    const payment = await Charge(declinedBy("PAYER_ACTION_REQUIRED"));
    assert.equal(payment.status, "failed");
    assert.equal(payment.failure?.code, "authentication_failed");
    assert.equal(payment.redirectUrl, undefined);
  });

  it("refuses a method saved for another customer before charging it", async () => {
    const before = standIn.callsTo("POST", /\/orders/).length;
    await assertRefused(
      Charge(method, { customer: "customer_0000000009" }),
      "CustomerNotFoundError",
    );
    assert.equal(standIn.callsTo("POST", /\/orders/).length, before);
  });
});

describe("[paypal] idempotency", () => {
  before(useStandIn);

  it("charges once for a replayed key, and answers with the same payment", async () => {
    const [idempotencyKey, request] = [key(), { reference: reference() }];
    const first = await Charge(method, request, idempotencyKey);
    const second = await Charge(method, request, idempotencyKey);
    assert.deepEqual(second, first);
    assert.equal(ordersOpened(request.reference), 1);
  });

  it("answers a replayed key with the decline it got, without a new attempt", async () => {
    const [idempotencyKey, request] = [key(), { reference: reference() }];
    const declined = declinedBy("INSTRUMENT_DECLINED");
    const first = await Charge(declined, request, idempotencyKey);
    const attempts = standIn.callsTo("POST", CHARGES).length;
    const second = await Charge(declined, request, idempotencyKey);
    assert.deepEqual(second, first);
    assert.equal(standIn.callsTo("POST", CHARGES).length, attempts);
  });

  for (const { kind, said } of [
    { kind: "drop", said: "PayPal never got the charge" },
    { kind: "lose", said: "PayPal charged and its answer was lost" },
  ] as const) {
    it(`charges once when a key is retried after ${said}`, async () => {
      const [idempotencyKey, request] = [key(), { reference: reference() }];
      standIn.injectFault({ kind, on: CHARGES });
      await assertRefused(
        Charge(method, request, idempotencyKey),
        "PaymentError",
        "unreachable",
      );
      const payment = await Charge(method, request, idempotencyKey);
      assert.equal(payment.status, "succeeded");
      assert.equal(ordersOpened(request.reference), 1);
    });
  }

  it("sends request IDs PayPal accepts, whatever the caller's key", async () => {
    const long = "k".repeat(500);
    const before = standIn.calls.length;
    const { id } = await Charge(method, {}, long);
    await RefundPayment({ payment: id }, long);
    const sent = standIn.calls
      .slice(before)
      .flatMap(({ requestId }) => requestId ?? []);
    assert.ok(sent.length >= 3, "an order, a capture and a refund");
    assert.equal(new Set(sent).size, sent.length);
    for (const requestId of sent) {
      assert.ok(requestId.length <= REQUEST_ID_LIMIT);
    }
  });
});

describe("[paypal] capturing", () => {
  before(useStandIn);

  const authorize = () => Charge(method, { authorizeOnly: true });

  it("captures part of an authorization once, and releases the rest", async () => {
    const authorized = await authorize();
    assert.equal(authorized.status, "authorized");
    const idempotencyKey = key();
    const captured = await CapturePayment(
      authorized.id,
      idempotencyKey,
      eur(1000),
    );
    assert.equal(captured.status, "succeeded");
    assert.deepEqual(captured.amount, eur(2500));
    assert.deepEqual(captured.amountCaptured, eur(1000));
    const sent = standIn.callsTo("POST", /authorizations.*capture$/).pop();
    assert.equal(sent?.body.final_capture, true);

    await assertRefused(
      CapturePayment(authorized.id, key(), eur(500)),
      "InvalidPaymentStateError",
    );
    const replayed = await CapturePayment(
      authorized.id,
      idempotencyKey,
      eur(1000),
    );
    assert.deepEqual(replayed, captured);
  });

  it("refuses to capture more than was authorized, without asking PayPal", async () => {
    const { id } = await authorize();
    const before = standIn.callsTo("POST", /capture$/).length;
    await assertRefused(
      CapturePayment(id, key(), eur(2501)),
      "InvalidPaymentStateError",
      "MAX_CAPTURE_AMOUNT_EXCEEDED",
    );
    assert.equal(standIn.callsTo("POST", /capture$/).length, before);
  });

  it("leaves a payment authorized when its capture is declined", async () => {
    const { id } = await authorize();
    standIn.scriptCapture({ status: "DECLINED", reason: "OTHER" });
    const payment = await CapturePayment(id, key());
    assert.equal(payment.status, "authorized");
    assert.equal(payment.amountCaptured.value, 0);
  });

  it("reports an authorization with no capture left as a state error", async () => {
    const { id } = await authorize();
    refuseNext(/authorizations.*capture$/, "MAX_CAPTURE_COUNT_EXCEEDED");
    await assertRefused(
      CapturePayment(id, key()),
      "InvalidPaymentStateError",
      "MAX_CAPTURE_COUNT_EXCEEDED",
    );
  });

  it("voids an authorization, after which nothing can be captured", async () => {
    const { id } = await authorize();
    assert.equal((await CancelPayment(id, key())).status, "canceled");
    await assertRefused(CapturePayment(id, key()), "InvalidPaymentStateError");
  });
});

describe("[paypal] refunding", () => {
  before(useStandIn);

  let payment: Payment;
  beforeEach(async () => {
    payment = await Charge(method);
  });

  it("refunds in parts up to what was captured, and no further", async () => {
    const { id } = payment;
    const part = await RefundPayment({ payment: id, amount: eur(900) }, key());
    assert.equal(part.status, "succeeded");
    assert.deepEqual(part.amount, eur(900));
    assert.deepEqual((await GetPayment(id)).amountRefunded, eur(900));

    await assertRefused(
      RefundPayment({ payment: id, amount: eur(1601) }, key()),
      "InvalidPaymentStateError",
      "REFUND_AMOUNT_EXCEEDED",
    );
    const rest = await RefundPayment({ payment: id }, key());
    assert.deepEqual(rest.amount, eur(1600));
    const refunded = await GetPayment(id);
    assert.equal(refunded.status, "succeeded");
    assert.deepEqual(refunded.amountRefunded, eur(2500));
    await assertRefused(
      RefundPayment({ payment: id }, key()),
      "InvalidPaymentStateError",
      "CAPTURE_FULLY_REFUNDED",
    );
  });

  it("refuses to refund a payment whose capture was declined", async () => {
    standIn.scriptCapture({ status: "DECLINED", reason: "OTHER" });
    const { id } = await Charge(method);
    await assertRefused(
      RefundPayment({ payment: id }, key()),
      "InvalidPaymentStateError",
    );
  });

  it("reports a captured amount already refunded as a state error", async () => {
    refuseNext(/refund$/, "CAPTURED_AMOUNT_FULLY_REFUNDED");
    await assertRefused(
      RefundPayment({ payment: payment.id }, key()),
      "InvalidPaymentStateError",
      "CAPTURED_AMOUNT_FULLY_REFUNDED",
    );
  });

  it("refunds once for a replayed key, the first answer having been lost", async () => {
    const request = { payment: payment.id, amount: eur(500) };
    const idempotencyKey = key();
    standIn.injectFault({ kind: "lose", on: /refund$/ });
    await assertRefused(
      RefundPayment(request, idempotencyKey),
      "PaymentError",
      "unreachable",
    );
    const refund = await RefundPayment(request, idempotencyKey);
    assert.deepEqual(await GetRefund(refund.id), refund);
    assert.deepEqual((await GetPayment(payment.id)).amountRefunded, eur(500));
  });

  it("keeps a pending refund out of the total until PayPal settles it", async () => {
    standIn.scriptRefund({ status: "PENDING", reason: "ECHECK" });
    const refund = await RefundPayment({ payment: payment.id }, key());
    assert.equal(refund.status, "pending");
    assert.equal((await GetPayment(payment.id)).amountRefunded.value, 0);

    standIn.settleRefund(refund.id, "COMPLETED");
    assert.equal((await GetRefund(refund.id)).status, "succeeded");
    assert.deepEqual((await GetPayment(payment.id)).amountRefunded, eur(2500));
  });

  it("gives back a refund's metadata", async () => {
    const metadata = { ticket: "T-42 é" };
    const { id } = await RefundPayment(
      { payment: payment.id, metadata, reason: "duplicate" },
      key(),
    );
    assert.deepEqual((await GetRefund(id)).metadata, metadata);
  });
});

describe("[paypal] what an order keeps", () => {
  before(useStandIn);

  it("gives back a reference with quotes, spaces and accents, even once closed", async () => {
    const awkward = `O'Brien ~ "é" ${reference()}`;
    const declined = declinedBy("INSTRUMENT_DECLINED");
    const paid = await Charge(method, { reference: awkward });
    const failed = await Charge(declined, { reference: awkward });
    assert.equal(failed.status, "failed");
    assert.equal((await GetPayment(paid.id)).reference, awkward);
    assert.equal((await GetPayment(failed.id)).reference, awkward);
  });

  it("refuses metadata PayPal has no room for, before creating anything", async () => {
    const before = standIn.calls.length;
    const metadata = { note: "x".repeat(255) };
    await assertRefused(
      Charge(method, { metadata }),
      "PaymentError",
      "INVALID_STRING_LENGTH",
    );
    assert.equal(standIn.calls.length, before);
  });
});
