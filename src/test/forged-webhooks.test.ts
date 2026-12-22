import assert from "node:assert/strict";
import {
  CapturePayment,
  RefundPayment,
  VerifyWebhook,
  type WebhookRequest,
} from "@antelopejs/interface-payment";

import { STAND_IN_TIMEOUT_MS, TEST_WEBHOOK_ID } from "./constants";
import { Forge } from "./forgery";
import type { StandIn } from "./standin";
import { type JsonObject, ParseObject } from "./standin/json";
import {
  Charge,
  OpenSession,
  RequireMethod,
  RequireStandIn,
  assertRefused,
  assertRetryable,
  eur,
  key,
} from "./support";

const AUTHORIZED = "PAYMENT.AUTHORIZATION.CREATED";
const CAPTURED = "PAYMENT.CAPTURE.COMPLETED";
const PENDING = "PAYMENT.CAPTURE.PENDING";
const REFUNDED = "PAYMENT.CAPTURE.REFUNDED";
const REVERSED = "CHECKOUT.PAYMENT-APPROVAL.REVERSED";
const EVENT_READS = /\/webhooks-events\//;
const UNKNOWN_ID = "WH-0AB12345CD678901E-0AB12345CD678901E";
const UNAVAILABLE = 503;
const MARGIN_MS = 500;

let standIn: StandIn;
let method: string;

function useStandIn(this: Mocha.Context): void {
  standIn = RequireStandIn(this);
  method = RequireMethod(this);
}

function eventIn({ body }: WebhookRequest): JsonObject {
  return ParseObject(Buffer.from(body).toString("utf8"));
}

function forge(delivery: WebhookRequest, changes: JsonObject): WebhookRequest {
  return Forge(delivery, { ...eventIn(delivery), ...changes });
}

function about(order: string): JsonObject {
  return {
    id: "0AB12345CD678901E",
    status: "COMPLETED",
    supplementary_data: { related_ids: { order_id: order } },
  };
}

async function capturedDelivery(): Promise<WebhookRequest> {
  const { id } = await Charge(method);
  return standIn.deliver(id, CAPTURED, TEST_WEBHOOK_ID);
}

function published(id: string, type: string, resource: JsonObject) {
  const event = {
    id,
    event_type: type,
    create_time: "2026-01-02T03:04:05.000Z",
    resource,
  };
  return standIn.publish(event, TEST_WEBHOOK_ID);
}

describe("[paypal] a forged body whose CRC32 is the one signed", () => {
  before(useStandIn);

  async function assertChangesNothing(
    delivery: WebhookRequest,
    changes: JsonObject,
  ): Promise<void> {
    const genuine = await VerifyWebhook(delivery);
    assert.ok(genuine);
    assert.deepEqual(await VerifyWebhook(forge(delivery, changes)), genuine);
  }

  it("cannot report an unpaid order as succeeded under an invented event ID", async () => {
    const delivery = await capturedDelivery();
    const { id } = await OpenSession();
    const changes = { id: UNKNOWN_ID, resource: about(id) };
    await assertRefused(
      VerifyWebhook(forge(delivery, changes)),
      "WebhookVerificationError",
    );
  });

  it("cannot move a succeeded event to an unpaid order", async () => {
    const delivery = await capturedDelivery();
    const { id } = await OpenSession();
    await assertChangesNothing(delivery, { resource: about(id) });
  });

  it("cannot turn a pending capture into a succeeded one", async () => {
    standIn.scriptCapture({ status: "PENDING", reason: "PENDING_REVIEW" });
    const { id } = await Charge(method);
    const delivery = standIn.deliver(id, PENDING, TEST_WEBHOOK_ID);
    await assertChangesNothing(delivery, { event_type: CAPTURED });
  });

  it("cannot change a dispute's ID, amount or reason", async () => {
    const { id } = await Charge(method);
    const [{ resource: capture }] = standIn.eventsOf(id);
    const transaction = ParseObject(JSON.stringify(capture)).id;
    const resource = {
      dispute_id: "PP-D-27803",
      reason: "MERCHANDISE_OR_SERVICE_NOT_RECEIVED",
      dispute_amount: { currency_code: "EUR", value: "12.50" },
      disputed_transactions: [{ seller_transaction_id: transaction }],
    };
    const type = "CUSTOMER.DISPUTE.CREATED";
    const delivery = published("WH-disputed", type, resource);
    for (const change of [
      { dispute_id: "PP-D-66666" },
      { dispute_amount: { currency_code: "EUR", value: "0.01" } },
      { reason: "UNAUTHORISED" },
    ]) {
      const forged = { ...resource, ...change };
      await assertChangesNothing(delivery, { resource: forged });
    }
  });

  it("cannot change a refund", async () => {
    const { id } = await Charge(method);
    await RefundPayment({ payment: id, amount: eur(700) }, key());
    const delivery = standIn.deliver(id, REFUNDED, TEST_WEBHOOK_ID);
    const { resource } = eventIn(delivery);
    const genuine = ParseObject(JSON.stringify(resource));
    for (const change of [
      { id: "0AB12345CD678901E" },
      { amount: { currency_code: "EUR", value: "25.00" } },
      { status: "FAILED" },
    ]) {
      await assertChangesNothing(delivery, {
        resource: { ...genuine, ...change },
      });
    }
  });

  it("cannot make a replay look new", async () => {
    const delivery = await capturedDelivery();
    await assertChangesNothing(delivery, {
      create_time: "2030-01-01T00:00:00.000Z",
    });
    await assertRefused(
      VerifyWebhook(forge(delivery, { id: UNKNOWN_ID })),
      "WebhookVerificationError",
    );
  });

  it("gives another event as PayPal holds it when it names that one", async () => {
    const [delivery, other] = [
      await capturedDelivery(),
      await capturedDelivery(),
    ];
    const { id } = eventIn(other);
    assert.deepEqual(
      await VerifyWebhook(forge(delivery, { id })),
      await VerifyWebhook(other),
    );
  });

  for (const id of ["", "..", "../webhooks", "WH-1?a=b", "A".repeat(51)]) {
    it(`never sends PayPal the event ID "${id}"`, async () => {
      const delivery = await capturedDelivery();
      const before = standIn.calls.length;
      await assertRefused(
        VerifyWebhook(forge(delivery, { id })),
        "WebhookVerificationError",
      );
      assert.equal(standIn.calls.length, before);
    });
  }
});

describe("[paypal] an event the payment read back contradicts", () => {
  before(useStandIn);

  for (const { type, event } of [
    { type: CAPTURED, event: "WH-early-capture" },
    { type: PENDING, event: "WH-early-review" },
    { type: AUTHORIZED, event: "WH-early-hold" },
  ]) {
    it(`is sent again when the order does not show the ${type} yet`, async () => {
      const { id } = await OpenSession();
      standIn.approve(id);
      const delivery = published(event, type, about(id));
      await assertRefused(VerifyWebhook(delivery), "PaymentError");
    });
  }

  it("is dropped when a hold has been captured since", async () => {
    const { id } = await Charge(method, { authorizeOnly: true });
    await CapturePayment(id, key());
    const delivery = standIn.deliver(id, AUTHORIZED, TEST_WEBHOOK_ID);
    assert.equal(await VerifyWebhook(delivery), undefined);
  });

  it("is dropped when a pending capture has completed since", async () => {
    const { id } = await Charge(method);
    const delivery = published("WH-late", PENDING, about(id));
    assert.equal(await VerifyWebhook(delivery), undefined);
  });

  it("is dropped when an approval is reversed on an order with a capture", async () => {
    standIn.scriptCapture({ status: "PENDING", reason: "PENDING_REVIEW" });
    const { id } = await Charge(method);
    const delivery = published("WH-reversed", REVERSED, { order_id: id });
    assert.equal(await VerifyWebhook(delivery), undefined);
  });
});

describe("[paypal] reading a delivery back from PayPal", () => {
  before(useStandIn);

  afterEach(() => {
    standIn.setLatency(0);
    standIn.clearFaults();
  });

  it("costs one call beside the read of the payment", async () => {
    const delivery = await capturedDelivery();
    const before = standIn.calls.length;
    const event = await VerifyWebhook(delivery);
    assert.deepEqual(
      standIn.calls.slice(before).map(({ path }) => path),
      [
        `/v1/notifications/webhooks-events/${event?.id}`,
        `/v2/checkout/orders/${event?.payment?.id}`,
      ],
    );
  });

  for (const { status, name } of [
    { status: 404, name: "RESOURCE_NOT_FOUND" },
    { status: 400, name: "INVALID_RESOURCE_ID" },
  ]) {
    it(`refuses an event PayPal answers ${status} ${name} for`, async () => {
      const delivery = await capturedDelivery();
      const body = { name };
      standIn.injectFault({ kind: "status", status, body, on: EVENT_READS });
      await assertRefused(VerifyWebhook(delivery), "WebhookVerificationError");
    });
  }

  it("leaves the delivery to be sent again while PayPal is down", async () => {
    const delivery = await capturedDelivery();
    const name = "SERVICE_UNAVAILABLE";
    const body = { name };
    const status = UNAVAILABLE;
    standIn.injectFault({ kind: "status", status, body, on: EVENT_READS });
    await assertRetryable(VerifyWebhook(delivery), name);
    assert.equal((await VerifyWebhook(delivery))?.type, "payment.succeeded");
  });

  it("gives up within timeoutMs when each answer is slow but in time", async () => {
    const delivery = await capturedDelivery();
    standIn.setLatency(STAND_IN_TIMEOUT_MS * 0.7);
    const start = performance.now();
    await assertRetryable(VerifyWebhook(delivery), "unreachable");
    const took = performance.now() - start;
    assert.ok(took < STAND_IN_TIMEOUT_MS + MARGIN_MS, `took ${took} ms`);
  });
});
