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

  before(async () => {
    server = createServer((request, response) => {
      const answer = request.url?.endsWith("/token") ? token : next;
      response.writeHead(answer.status, { Location: "https://forger.example" });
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

  async function rejection(answers: { next?: Answer; token?: Answer }) {
    token = answers.token ?? TOKEN;
    next = answers.next ?? TOKEN;
    const client = new PayPalClient({
      baseUrl,
      clientId: "suite",
      clientSecret: "suite",
      timeoutMs: 5000,
    });
    return client.send(READ, IsOrder).then(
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
  });

  it("refuses a token answer without a token", async () => {
    const cause = await rejection({ token: { status: 200, body: "{}" } });
    assert.ok(cause instanceof PayPalApiError);
  });
});
