import assert from "node:assert/strict";
import {
  CreateCustomer,
  GetPayment,
  VerifyWebhook,
} from "@antelopejs/interface-payment";

import { STAND_IN_TIMEOUT_MS, TEST_WEBHOOK_ID } from "./constants";
import type { StandIn } from "./standin";
import {
  Charge,
  OpenSession,
  RequireMethod,
  RequireStandIn,
  SUITE_TIMEOUT,
  assertRetryable,
  key,
} from "./support";

const TOKENS = /\/v1\/oauth2\/token$/;
const NEVER_MS = 60_000;
/**
 * Node's fetch frees a connection just after its answer has been read. A caller
 * that goes on at once finds it busy and opens a second one, then alternates.
 */
const CONNECTIONS_PER_CALLER = 2;
/** The timeout, and as much again for a busy machine. */
const BOUND_MS = STAND_IN_TIMEOUT_MS * 2;

/** Asserts a call gives up as unreachable, and returns how many milliseconds it took. */
async function timeToGiveUp<T>(call: () => Promise<T>): Promise<number> {
  const start = performance.now();
  await assertRetryable(call(), "unreachable");
  return performance.now() - start;
}

describe("[paypal] connections to PayPal", function () {
  this.timeout(SUITE_TIMEOUT);
  let standIn: StandIn;
  let method: string;

  before(function () {
    standIn = RequireStandIn(this);
    method = RequireMethod(this);
  });

  afterEach(() => {
    standIn.setLatency(0);
    standIn.clearFaults();
  });

  for (const { workers, charges } of [
    { workers: 1, charges: 20 },
    { workers: 8, charges: 20 },
  ]) {
    it(`reuses its connections for ${charges} charges in a row, ${workers} at a time`, async () => {
      standIn.setLatency(5);
      const [calls, connections] = [standIn.calls.length, standIn.connections];
      const worker = async () => {
        for (let index = 0; index < charges; index += 1) await Charge(method);
      };
      await Promise.all(Array.from({ length: workers }, worker));
      assert.equal(standIn.calls.length - calls, workers * charges * 2);
      const opened = standIn.connections - connections;
      assert.ok(
        opened <= workers * CONNECTIONS_PER_CALLER,
        `opened ${opened} connections`,
      );
    });
  }

  for (const kind of ["slow", "stall"] as const) {
    it(`gives up on a ${kind} answer once the timeout has passed`, async () => {
      standIn.injectFault({ kind, ms: NEVER_MS });
      const took = await timeToGiveUp(() => CreateCustomer({}, key()));
      assert.ok(took >= STAND_IN_TIMEOUT_MS - 50, `gave up after ${took} ms`);
      assert.ok(took < BOUND_MS, `gave up after ${took} ms`);
    });
  }

  it("gives up on a webhook PayPal's API is too slow to complete", async () => {
    const { id } = await OpenSession();
    standIn.approve(id);
    const approved = "CHECKOUT.ORDER.APPROVED";
    const delivery = standIn.deliver(id, approved, TEST_WEBHOOK_ID);
    standIn.injectFault({ kind: "slow", ms: NEVER_MS });
    const took = await timeToGiveUp(() => VerifyWebhook(delivery));
    assert.ok(took < BOUND_MS, `gave up after ${took} ms`);
  });

  for (const { status, name } of [
    { status: 429, name: "RATE_LIMIT_REACHED" },
    { status: 500, name: "INTERNAL_SERVER_ERROR" },
    { status: 503, name: "SERVICE_UNAVAILABLE" },
  ]) {
    it(`leaves a ${status} for the caller to retry, and does not resend it`, async () => {
      standIn.injectFault({ kind: "status", status, body: { name } });
      await assertRetryable(Charge(method), name);
    });
  }

  it("asks for one access token when many calls find theirs revoked", async () => {
    const payment = await Charge(method);
    const before = standIn.callsTo("POST", TOKENS).length;
    standIn.revokeTokens();
    const reads = Array.from({ length: 10 }, () => GetPayment(payment.id));
    for (const read of await Promise.all(reads)) {
      assert.deepEqual(read, payment);
    }
    assert.equal(standIn.callsTo("POST", TOKENS).length, before + 1);
  });

  it("resends a call once only when PayPal keeps refusing its token", async () => {
    const body = { error: "invalid_token" };
    standIn.injectFault(
      { kind: "status", status: 401, body, on: /setup-tokens$/ },
      2,
    );
    await assertRetryable(CreateCustomer({}, key()), "invalid_token");
  });
});
