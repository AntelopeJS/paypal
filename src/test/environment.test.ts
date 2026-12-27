import assert from "node:assert/strict";

import { type Config, ToAccount } from "../config";
import { ResolveEnvironment } from "./environment";

const CREDENTIALS = { clientId: "suite", clientSecret: "suite" };

describe("[paypal] choosing between the sandbox and the stand-in", () => {
  it("runs against the stand-in when no credential is set", () => {
    const empty = { PAYPAL_CLIENT_ID: "", PAYPAL_CLIENT_SECRET: "" };
    assert.deepEqual(ResolveEnvironment({}), { mode: "stand-in" });
    assert.deepEqual(ResolveEnvironment(empty), { mode: "stand-in" });
  });

  it("runs live when both credentials are set", () => {
    const environment = ResolveEnvironment({
      PAYPAL_CLIENT_ID: "suite",
      PAYPAL_CLIENT_SECRET: "suite",
      PAYPAL_TEST_METHOD: "8kk8451t",
    });
    assert.deepEqual(environment, {
      ...CREDENTIALS,
      mode: "live",
      method: "8kk8451t",
      declinedMethod: undefined,
    });
  });

  it("refuses half a configuration rather than quietly testing the stand-in", () => {
    for (const name of ["PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET"]) {
      assert.throws(
        () => ResolveEnvironment({ [name]: "suite" }),
        /both PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET/,
      );
    }
  });
});

describe("[paypal] where an account sends its calls", () => {
  it("takes real money only when the configuration says production", () => {
    const sandbox = ToAccount(CREDENTIALS, CREDENTIALS);
    const live = { ...CREDENTIALS, environment: "production" } as const;
    assert.equal(sandbox.client.baseUrl, "https://api-m.sandbox.paypal.com");
    assert.equal(
      ToAccount(live, live).client.baseUrl,
      "https://api-m.paypal.com",
    );
  });

  it("refuses an environment it does not know rather than call no host", () => {
    const config: Config = { ...CREDENTIALS };
    Reflect.set(config, "environment", "live");
    assert.throws(() => ToAccount(config, config), /environment "live"/);
  });

  it("gives every account the module's timeout", () => {
    const config = { ...CREDENTIALS, timeoutMs: 1234 };
    assert.equal(ToAccount(CREDENTIALS, config).timeoutMs, 1234);
    assert.equal(ToAccount(CREDENTIALS, CREDENTIALS).timeoutMs, 30_000);
  });
});
