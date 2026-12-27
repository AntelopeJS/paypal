import type { Account } from "./implementations/payment/accounts";
import { PayPalClient } from "./implementations/payment/http";
import { LookUp } from "./implementations/payment/lookup";

export type PayPalEnvironment = "production" | "sandbox";

export interface AccountConfig {
  /** The REST app's client ID, from the PayPal Developer Dashboard. */
  clientId: string;
  /** The REST app's client secret. */
  clientSecret: string;
  /**
   * Which PayPal the credentials belong to. Default `sandbox`, so an account
   * takes real money only when it says so.
   */
  environment?: PayPalEnvironment;
  /**
   * Replaces the environment's API host, for a proxy or a local stand-in. It may
   * end in a path, which every call then starts with.
   */
  baseUrl?: string;
  /** The ID of the webhook registered for this account. Webhooks are refused without it. */
  webhookId?: string;
}

export interface Config extends AccountConfig {
  /**
   * Additional PayPal accounts, keyed by the name callers pass as the payment
   * interface's trailing `provider` selector. The top-level fields are the
   * default account, used when no selector is given.
   */
  accounts?: Record<string, AccountConfig>;
  /**
   * How long one HTTP exchange with PayPal may take, and how long the whole of
   * `VerifyWebhook` may. Default 30 seconds.
   */
  timeoutMs?: number;
}

const BASE_URLS = {
  production: "https://api-m.paypal.com",
  sandbox: "https://api-m.sandbox.paypal.com",
} satisfies Record<PayPalEnvironment, string>;

const DEFAULT_TIMEOUT_MS = 30_000;

function baseUrlOf({
  baseUrl,
  environment = "sandbox",
}: AccountConfig): string {
  const url = baseUrl || LookUp(BASE_URLS, environment);
  if (url) return url;
  throw new Error(
    `PayPal has no environment "${environment}": use "sandbox" or "production"`,
  );
}

export function ToAccount(account: AccountConfig, config: Config): Account {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    client: new PayPalClient({
      baseUrl: baseUrlOf(account),
      clientId: account.clientId,
      clientSecret: account.clientSecret,
      timeoutMs,
    }),
    webhookId: account.webhookId ?? "",
    timeoutMs,
    deletedCustomers: new Set(),
  };
}
