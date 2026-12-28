import assert from "node:assert/strict";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";

import {
  PayPalApiError,
  PayPalClient,
  PayPalTransportError,
} from "../implementations/payment/http";
import { IsOrder } from "../implementations/payment/resources";

interface Answer {
  status: number;
  body: string;
}

const READ = { method: "GET", path: "/v2/checkout/orders/1" } as const;
const TOKEN: Answer = {
  status: 200,
  body: '{"access_token":"suite","expires_in":3600}',
};
const ORDER: Answer = { status: 200, body: '{"id":"1","status":"CREATED"}' };
const ELSEWHERE = "/elsewhere";

function isTcpAddress(
  address: string | AddressInfo | null,
): address is AddressInfo {
  return typeof address === "object" && address !== null;
}

describe("[paypal] client, on answers PayPal does not document", () => {
  let server: Server;
  let baseUrl: string;
  let token = TOKEN;
  let next = TOKEN;
  const requested: string[] = [];

  before(async () => {
    server = createServer((request, response) => {
      requested.push(request.url ?? "");
      const answer = request.url?.endsWith("/token") ? token : next;
      response.writeHead(answer.status, { Location: ELSEWHERE });
      response.end(answer.body);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(isTcpAddress(address));
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  function clientAt(address: string): PayPalClient {
    return new PayPalClient({
      baseUrl: address,
      clientId: "suite",
      clientSecret: "suite",
      timeoutMs: 5000,
    });
  }

  async function rejection(answers: { next?: Answer; token?: Answer }) {
    token = answers.token ?? TOKEN;
    next = answers.next ?? TOKEN;
    return clientAt(baseUrl)
      .send(READ, IsOrder)
      .then(
        () => assert.fail("The call must be refused"),
        (cause: unknown) => cause,
      );
  }

  for (const { body, what } of [
    { what: "an HTML page", body: "<html>gateway</html>" },
    { what: "an empty body", body: "" },
    { what: "JSON of another shape", body: "[1,2]" },
    { what: "an order without an ID", body: '{"status":"CREATED"}' },
  ]) {
    it(`refuses a success that carries ${what}`, async () => {
      const cause = await rejection({ next: { status: 200, body } });
      assert.ok(cause instanceof PayPalApiError);
      assert.equal(cause.errorName, "UNEXPECTED_RESPONSE");
    });
  }

  it("keeps the status of an error whose body is not PayPal's", async () => {
    const body = '{"name":"BAD","details":"none"}';
    const cause = await rejection({ next: { status: 502, body } });
    assert.ok(cause instanceof PayPalApiError);
    assert.equal(cause.status, 502);
    assert.deepEqual(cause.issues, []);
  });

  it("follows no redirect, which would carry the access token elsewhere", async () => {
    const cause = await rejection({ next: { status: 302, body: "" } });
    assert.ok(cause instanceof PayPalTransportError);
    assert.ok(!requested.includes(ELSEWHERE));
  });

  for (const path of ["/paypal", "/paypal/"]) {
    it(`keeps the path of a proxy configured at ${path}`, async () => {
      token = TOKEN;
      next = ORDER;
      requested.length = 0;
      await clientAt(`${baseUrl}${path}`).send(READ, IsOrder);
      assert.deepEqual(requested, [
        "/paypal/v1/oauth2/token",
        "/paypal/v2/checkout/orders/1",
      ]);
    });
  }

  it("refuses a token answer without a token", async () => {
    const token = { status: 200, body: '{"expires_in":3600}' };
    const cause = await rejection({ token, next: ORDER });
    assert.ok(cause instanceof PayPalApiError);
  });
});
