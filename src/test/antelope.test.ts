import {
  type AntelopeConfig,
  defineConfig,
} from "@antelopejs/interface-core/config";
import { MongoMemoryServer } from "mongodb-memory-server-core";

import type { Config } from "../config";
import {
  SECONDARY_WEBHOOK_ID,
  STAND_IN_TIMEOUT_MS,
  TEST_WEBHOOK_ID,
} from "./constants";
import { type LiveEnvironment, ResolveEnvironment } from "./environment";
import { RegisterStandIn, STAND_IN_CREDENTIALS, StandIn } from "./standin";

const MONGO_VERSION = "8.0.8";
const POLL_MS = 100;
const HOUR_MS = 60 * 60 * 1000;
const REPLAY_WINDOW_MS = 5 * HOUR_MS;

let standIn: StandIn | undefined;
let mongod: MongoMemoryServer | undefined;

function useMethods(
  method: string | undefined,
  declined: string | undefined,
): void {
  if (method) process.env.ANTELOPE_PAYMENT_TEST_METHOD = method;
  if (declined) process.env.ANTELOPE_PAYMENT_TEST_METHOD_DECLINED = declined;
}

function liveConfig(environment: LiveEnvironment): Config {
  const { clientId, clientSecret, declinedMethod, method } = environment;
  useMethods(method, declinedMethod);
  const account = { clientId, clientSecret, webhookId: TEST_WEBHOOK_ID };
  return { ...account, accounts: { secondary: account } };
}

async function standInConfig(): Promise<Config> {
  standIn = new StandIn();
  const baseUrl = await standIn.start();
  RegisterStandIn(standIn);
  const customer = "customer_0000000001";
  useMethods(
    standIn.saveMethod(customer),
    standIn.saveMethod(customer, { refusal: "INSTRUMENT_DECLINED" }),
  );
  const account = { ...STAND_IN_CREDENTIALS, baseUrl };
  return {
    ...account,
    webhookId: TEST_WEBHOOK_ID,
    timeoutMs: STAND_IN_TIMEOUT_MS,
    accounts: { secondary: { ...account, webhookId: SECONDARY_WEBHOOK_ID } },
  };
}

function subscriptionModules(
  mongoUrl: string,
): NonNullable<AntelopeConfig["modules"]> {
  return {
    mongodb: {
      source: { type: "local", path: "node_modules/@antelopejs/mongodb" },
      config: { url: mongoUrl, database: "paypal_test" },
    },
    subscriptions: {
      source: {
        type: "local",
        path: "node_modules/@antelopejs/payment-subscriptions",
      },
      config: {
        pollIntervalMs: POLL_MS,
        sweepIntervalMs: POLL_MS,
        guaranteedReplayMs: REPLAY_WINDOW_MS,
      },
    },
    probe: { source: { type: "local", path: "test/renewal-probe" } },
  };
}

export default defineConfig({
  name: "paypal-test",
  cacheFolder: ".antelope/cache",
  modules: {
    local: { source: { type: "local", path: "." } },
  },
  test: {
    folder: "dist/test",
    async setup() {
      const environment = ResolveEnvironment(process.env);
      const config =
        environment.mode === "live"
          ? liveConfig(environment)
          : await standInConfig();
      mongod = await MongoMemoryServer.create({
        binary: { version: MONGO_VERSION },
      });
      return {
        modules: {
          local: { config },
          ...subscriptionModules(mongod.getUri()),
        },
      };
    },
    async cleanup() {
      await standIn?.stop();
      await mongod?.stop();
    },
  },
});
