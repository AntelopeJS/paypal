import assert from "node:assert/strict";
import {
  CancelPayment,
  CapturePayment,
  PAYMENT_EVENT_TYPES,
  type PaymentEvent,
  RefundPayment,
  VerifyWebhook,
  type WebhookRequest,
} from "@antelopejs/interface-payment";

import { SECONDARY_WEBHOOK_ID, TEST_WEBHOOK_ID } from "./constants";
import type { StandIn } from "./standin";
import { type JsonObject, TextAt } from "./standin/json";
import { WebhookSigner } from "./standin/signing";
import {
  Charge,
  RequireMethod,
  RequireStandIn,
  assertRefused,
  assertRetryable,
  eur,
  key,
} from "./support";

const CAPTURED = "PAYMENT.CAPTURE.COMPLETED";
const CERTIFICATES = "https://api.paypal.com/v1/notifications/certs/";

function withHeader(
  delivery: WebhookRequest,
  name: string,
  value: string | undefined,
): WebhookRequest {
  return { ...delivery, headers: { ...delivery.headers, [name]: value } };
}

let standIn: StandIn;
let method: string;

function useStandIn(this: Mocha.Context): void {
  standIn = RequireStandIn(this);
  method = RequireMethod(this);
}

async function capturedDelivery(): Promise<WebhookRequest> {
  const { id } = await Charge(method);
  return standIn.deliver(id, CAPTURED, TEST_WEBHOOK_ID);
}

async function received(
  order: string,
  type: string,
): Promise<PaymentEvent | undefined> {
  const delivery = standIn.deliver(order, type, TEST_WEBHOOK_ID);
  const event = await VerifyWebhook(delivery);
  assert.ok(!event || PAYMENT_EVENT_TYPES.includes(event.type));
  return event;
}

describe("[paypal] establishing a delivery", () => {
  before(useStandIn);

  it("refuses a signature that is not the delivery's", async () => {
    const [one, other] = [await capturedDelivery(), await capturedDelivery()];
    const signature = String(other.headers["paypal-transmission-sig"]);
    await assertRefused(
      VerifyWebhook(withHeader(one, "paypal-transmission-sig", signature)),
      "WebhookVerificationError",
    );
  });

  it("refuses a body changed by one character", async () => {
    const delivery = await capturedDelivery();
    const text = Buffer.from(delivery.body).toString("utf8");
    const changed = text.replace('"25.00"', '"26.00"');
    assert.notEqual(changed, text);
    await assertRefused(
      VerifyWebhook({ ...delivery, body: Buffer.from(changed) }),
      "WebhookVerificationError",
    );
  });

  it("refuses a body parsed and written again", async () => {
    const delivery = await capturedDelivery();
    const parsed: unknown = JSON.parse(Buffer.from(delivery.body).toString());
    const body = Buffer.from(JSON.stringify(parsed, null, 2));
    await assertRefused(
      VerifyWebhook({ ...delivery, body }),
      "WebhookVerificationError",
    );
  });

  for (const { header, value } of [
    { header: "paypal-transmission-id", value: "another-id" },
    { header: "paypal-transmission-time", value: "2020-01-01T00:00:00Z" },
    { header: "paypal-auth-algo", value: "SHA1withRSA" },
    { header: "paypal-cert-url", value: undefined },
  ]) {
    it(`refuses a delivery whose ${header} is ${value ?? "missing"}`, async () => {
      const delivery = await capturedDelivery();
      await assertRefused(
        VerifyWebhook(withHeader(delivery, header, value)),
        "WebhookVerificationError",
      );
    });
  }

  it("gives a replayed delivery the same event ID, for the caller to drop", async () => {
    const delivery = await capturedDelivery();
    const first = await VerifyWebhook(delivery);
    const second = await VerifyWebhook(delivery);
    assert.ok(first?.id);
    assert.deepEqual(second, first);
  });

  it("accepts a delivery for the account it was sent to only", async () => {
    const { id } = await Charge(method);
    const delivery = standIn.deliver(id, CAPTURED, SECONDARY_WEBHOOK_ID);
    await assertRefused(VerifyWebhook(delivery), "WebhookVerificationError");
    const event = await VerifyWebhook(delivery, "secondary");
    assert.equal(event?.payment?.id, id);
    await assertRefused(VerifyWebhook(delivery, "unknown"), "PaymentError");
  });
});

describe("[paypal] PayPal's certificate", () => {
  before(useStandIn);

  for (const address of [
    "http://api.paypal.com/v1/notifications/certs/CERT-1",
    "https://forger.example/v1/notifications/certs/CERT-1",
    "https://api.paypal.com.forger.example/v1/notifications/certs/CERT-1",
    "https://notpaypal.com/v1/notifications/certs/CERT-1",
    "https://api.paypal.com@forger.example/v1/notifications/certs/CERT-1",
    "https://api.paypal.com:8443/v1/notifications/certs/CERT-1",
    "https://www.paypal.com/redirect/CERT-1",
    `${CERTIFICATES}../../CERT-1`,
    `${CERTIFICATES}CERT-1?next=https://forger.example`,
    "file:///etc/hosts",
    "not a url",
  ]) {
    it(`is never fetched from ${address}`, async () => {
      const forger = new WebhookSigner();
      const body = JSON.stringify({ id: "WH-1", event_type: CAPTURED });
      const now = new Date().toISOString();
      const forged = forger.sign(body, TEST_WEBHOOK_ID, now);
      const requested: string[] = [];
      const original = globalThis.fetch;
      globalThis.fetch = (input) => {
        requested.push(input instanceof Request ? input.url : String(input));
        return Promise.resolve(new Response(forger.certificate));
      };
      try {
        await assertRefused(
          VerifyWebhook(withHeader(forged, "paypal-cert-url", address)),
          "WebhookVerificationError",
        );
      } finally {
        globalThis.fetch = original;
      }
      assert.deepEqual(requested, []);
    });
  }

  it("is downloaded once for many deliveries", async () => {
    await VerifyWebhook(await capturedDelivery());
    const before = standIn.signer.downloads;
    await VerifyWebhook(await capturedDelivery());
    await VerifyWebhook(await capturedDelivery());
    assert.equal(standIn.signer.downloads, before);
  });

  it("leaves a delivery to be sent again while PayPal cannot serve it", async () => {
    const address = `${standIn.signer.certificateUrl}-not-seen-before`;
    const delivery = withHeader(
      await capturedDelivery(),
      "paypal-cert-url",
      address,
    );
    standIn.signer.isFailing = true;
    try {
      await assertRetryable(VerifyWebhook(delivery), "unreachable");
    } finally {
      standIn.signer.isFailing = false;
    }
    await assertRefused(VerifyWebhook(delivery), "WebhookVerificationError");
  });
});

describe("[paypal] normalising an event", () => {
  before(useStandIn);

  it("reports a capture as payment.succeeded", async () => {
    const { id } = await Charge(method);
    const event = await received(id, CAPTURED);
    assert.equal(event?.type, "payment.succeeded");
    assert.deepEqual(event.payment?.amountCaptured, eur(2500));
    const [sent] = standIn.eventsOf(id);
    assert.equal(event.id, sent.id);
    const sentAt = Date.parse(TextAt(sent, "create_time") ?? "");
    assert.equal(event.createdAt, sentAt);
  });

  it("reports a hold as payment.authorized, and its release as payment.canceled", async () => {
    const { id } = await Charge(method, { authorizeOnly: true });
    const held = await received(id, "PAYMENT.AUTHORIZATION.CREATED");
    assert.equal(held?.type, "payment.authorized");
    await CancelPayment(id, key());
    const released = await received(id, "PAYMENT.AUTHORIZATION.VOIDED");
    assert.equal(released?.type, "payment.canceled");
  });

  it("reports a hold PayPal has denied since as payment.failed", async () => {
    const { id } = await Charge(method, { authorizeOnly: true });
    standIn.denyAuthorization(id);
    const event = await received(id, "PAYMENT.AUTHORIZATION.CREATED");
    assert.equal(event?.type, "payment.failed");
    assert.equal(event.payment?.status, "failed");
  });

  it("reports a capture under review as payment.pending", async () => {
    standIn.scriptCapture({ status: "PENDING", reason: "PENDING_REVIEW" });
    const payment = await Charge(method);
    assert.equal(payment.status, "pending");
    const event = await received(payment.id, "PAYMENT.CAPTURE.PENDING");
    assert.equal(event?.type, "payment.pending");
  });

  it("reports a declined capture as payment.failed, with PayPal's reason", async () => {
    const reason = "DECLINED_BY_RISK_FRAUD_FILTERS";
    standIn.scriptCapture({ status: "DECLINED", reason });
    const { id } = await Charge(method);
    const event = await received(id, "PAYMENT.CAPTURE.DECLINED");
    assert.equal(event?.type, "payment.failed");
    assert.equal(event.payment?.failure?.providerCode, reason);
  });

  it("reports a capture denied after its review as payment.failed", async () => {
    standIn.scriptCapture({ status: "DECLINED", reason: "OTHER" });
    const { id } = await Charge(method);
    const [declined] = standIn.eventsOf(id);
    const denied = { event_type: "PAYMENT.CAPTURE.DENIED", id: "WH-denied" };
    const event = await VerifyWebhook(
      standIn.publish({ ...declined, ...denied }, TEST_WEBHOOK_ID),
    );
    assert.equal(event?.type, "payment.failed");
    assert.equal(event.payment?.id, id);
  });

  it("keeps a hold authorized when a capture of it is declined", async () => {
    const { id } = await Charge(method, { authorizeOnly: true });
    standIn.scriptCapture({ status: "DECLINED", reason: "OTHER" });
    await CapturePayment(id, key());
    const event = await received(id, "PAYMENT.CAPTURE.DECLINED");
    assert.equal(event?.type, "payment.authorized");
  });
});

describe("[paypal] normalising a refund or a dispute", () => {
  before(useStandIn);

  it("reports a refund with its payment", async () => {
    const { id } = await Charge(method);
    const request = { payment: id, amount: eur(700) };
    const refund = await RefundPayment(request, key());
    const event = await received(id, "PAYMENT.CAPTURE.REFUNDED");
    assert.equal(event?.type, "refund.succeeded");
    assert.deepEqual(event.refund, refund);
  });

  for (const { status, type } of [
    { status: "COMPLETED", type: "refund.succeeded" },
    { status: "FAILED", type: "refund.failed" },
  ] as const) {
    it(`reports a pending refund that is then ${status} as ${type}`, async () => {
      const { id } = await Charge(method);
      standIn.scriptRefund({ status: "PENDING", reason: "ECHECK" });
      const refund = await RefundPayment({ payment: id }, key());
      standIn.settleRefund(refund.id, status);
      const event = await received(id, `PAYMENT.REFUND.${status}`);
      assert.equal(event?.type, type);
      assert.equal(event.refund?.payment, id);
    });
  }

  function dispute(transaction: string): JsonObject {
    return {
      id: `WH-dispute-${transaction}`,
      event_type: "CUSTOMER.DISPUTE.CREATED",
      create_time: "2026-01-02T03:04:05.000Z",
      resource: {
        dispute_id: "PP-D-27803",
        reason: "MERCHANDISE_OR_SERVICE_NOT_RECEIVED",
        dispute_amount: { currency_code: "EUR", value: "12.50" },
        disputed_transactions: [{ seller_transaction_id: transaction }],
      },
    };
  }

  it("reports a dispute against the payment its transaction captured", async () => {
    const { id } = await Charge(method);
    const [captured] = standIn.eventsOf(id);
    const capture = TextAt(captured, "resource", "id") ?? "";
    const event = await VerifyWebhook(
      standIn.publish(dispute(capture), TEST_WEBHOOK_ID),
    );
    assert.equal(event?.type, "dispute.opened");
    assert.deepEqual(event.dispute, {
      id: "PP-D-27803",
      payment: id,
      amount: eur(1250),
      createdAt: Date.UTC(2026, 0, 2, 3, 4, 5),
      reason: "MERCHANDISE_OR_SERVICE_NOT_RECEIVED",
    });
  });

  it("ignores a dispute about a transaction of another integration", async () => {
    const delivery = standIn.publish(
      dispute("0AB12345CD678901E"),
      TEST_WEBHOOK_ID,
    );
    assert.equal(await VerifyWebhook(delivery), undefined);
  });

  it("ignores a genuine event of a type the interface does not model", async () => {
    for (const event_type of ["VAULT.PAYMENT-TOKEN.CREATED", "constructor"]) {
      const event = { id: "WH-2", event_type, resource: {} };
      const delivery = standIn.sign(event, TEST_WEBHOOK_ID);
      const before = standIn.calls.length;
      assert.equal(await VerifyWebhook(delivery), undefined);
      assert.equal(standIn.calls.length, before);
    }
  });
});
