import {
  type CardDetails,
  type Customer,
  type CustomerRequest,
  PaymentError,
  type PaymentMethod,
} from "@antelopejs/interface-payment";

import {
  type Account,
  AssertCustomer,
  GetAccount,
  RememberDeletion,
} from "./accounts";
import { Translating } from "./errors";
import { PayPalApiError, type PayPalClient } from "./http";
import { AssertCustomerId, AssertMethodId, RequestId } from "./ids";
import {
  IsPaymentToken,
  IsPaymentTokens,
  IsSetupToken,
  type PayPalPaymentToken,
} from "./resources";

const PAYMENT_TOKENS = "/v3/vault/payment-tokens";
const SETUP_TOKENS = "/v3/vault/setup-tokens";
const PAGE_SIZE = 5;
const LAST_PAGE = 10;
const LIST_LIMIT = PAGE_SIZE * LAST_PAGE;
const NOT_FOUND = 404;
const UNKNOWN_TIME = 0;
/** PayPal requires both URLs, and nobody is ever sent through this setup token. */
const UNUSED_URL = "https://example.com/";

/**
 * PayPal has no customer endpoint: it issues a customer ID with the first setup
 * token of a payer. So a setup token is created for that ID alone and left to
 * expire. PayPal keeps no email, name or metadata for it.
 */
export async function CreateCustomer(
  _request: CustomerRequest,
  idempotencyKey: string,
  provider?: string,
): Promise<Customer> {
  const { client } = GetAccount(provider);
  return Translating({ id: "", entity: "customer" }, async () => {
    const { customer } = await client.send(
      {
        method: "POST",
        path: SETUP_TOKENS,
        requestId: RequestId("customer", idempotencyKey),
        body: {
          payment_source: {
            paypal: {
              usage_type: "MERCHANT",
              experience_context: {
                return_url: UNUSED_URL,
                cancel_url: UNUSED_URL,
              },
            },
          },
        },
      },
      IsSetupToken,
    );
    return { id: customer.id };
  });
}

/** PayPal cannot be asked whether a customer exists, so this returns the ID it was given. */
export async function GetCustomer(
  id: string,
  provider?: string,
): Promise<Customer> {
  AssertCustomer(GetAccount(provider), id);
  return Promise.resolve({ id });
}

/** Reads one page. PayPal documents no 404 here; one could only mean nothing is saved. */
async function readPage(client: PayPalClient, customer: string, page: number) {
  const query = `customer_id=${customer}&page_size=${PAGE_SIZE}&page=${page}&total_required=true`;
  try {
    return await client.send(
      { method: "GET", path: `${PAYMENT_TOKENS}?${query}` },
      IsPaymentTokens,
    );
  } catch (cause) {
    if (cause instanceof PayPalApiError && cause.status === NOT_FOUND)
      return {};
    throw cause;
  }
}

async function readTokens(
  client: PayPalClient,
  customer: string,
): Promise<PayPalPaymentToken[]> {
  const tokens: PayPalPaymentToken[] = [];
  for (let page = 1; page <= LAST_PAGE; page += 1) {
    const { payment_tokens = [], total_pages = page } = await readPage(
      client,
      customer,
      page,
    );
    tokens.push(...payment_tokens);
    if (page >= total_pages) break;
  }
  return tokens;
}

export function ReadPaymentToken(
  client: PayPalClient,
  id: string,
): Promise<PayPalPaymentToken> {
  return client.send(
    { method: "GET", path: `${PAYMENT_TOKENS}/${id}` },
    IsPaymentToken,
  );
}

function deleteToken(client: PayPalClient, id: string): Promise<void> {
  return client.execute({ method: "DELETE", path: `${PAYMENT_TOKENS}/${id}` });
}

function toCard(token: PayPalPaymentToken): CardDetails | undefined {
  const card = token.payment_source?.card;
  if (!card) return undefined;
  const [year, month] = (card.expiry ?? "").split("-").map(Number);
  return {
    brand: card.brand ?? "unknown",
    last4: (card.last_digits ?? "").padStart(4, "0"),
    expiryMonth: month || 0,
    expiryYear: year || 0,
  };
}

function toMethod(token: PayPalPaymentToken, customer: string): PaymentMethod {
  const { apple_pay, paypal, venmo } = token.payment_source ?? {};
  const card = toCard(token);
  const type = (paypal ?? venmo ?? apple_pay) ? "wallet" : "other";
  const method: PaymentMethod = {
    id: token.id,
    type: card ? "card" : type,
    customer,
    createdAt: UNKNOWN_TIME,
  };
  if (card) method.card = card;
  return method;
}

/** PayPal does not say when a vault token was saved, so `createdAt` is 0. */
export async function ListPaymentMethods(
  customer: string,
  provider?: string,
): Promise<PaymentMethod[]> {
  const account = GetAccount(provider);
  AssertCustomer(account, customer);
  return Translating({ id: customer, entity: "customer" }, async () => {
    const tokens = await readTokens(account.client, customer);
    return tokens.map((token) => toMethod(token, customer));
  });
}

/** PayPal lists no more than its last page, so a full list is read again. */
async function deleteTokens({ client }: Account, customer: string) {
  const deleted = new Set<string>();
  let isFull = true;
  while (isFull) {
    const tokens = await readTokens(client, customer);
    const left = tokens.filter(({ id }) => !deleted.has(id));
    isFull = tokens.length >= LIST_LIMIT;
    if (isFull && left.length === 0) {
      throw new PaymentError(
        `PayPal still lists deleted methods of customer ${customer}, which may hide others`,
      );
    }
    await Promise.all(left.map(({ id }) => deleteToken(client, id)));
    for (const { id } of left) deleted.add(id);
  }
}

/**
 * Deletes every vault token of a customer. PayPal has no customer to delete, so
 * the deletion itself is remembered by this process only.
 */
export async function DeleteCustomer(
  id: string,
  _idempotencyKey: string,
  provider?: string,
): Promise<void> {
  AssertCustomerId(id);
  const account = GetAccount(provider);
  await Translating({ id, entity: "customer" }, () =>
    deleteTokens(account, id),
  );
  RememberDeletion(account, id);
}

/**
 * Reads the token first: PayPal documents no 404 for deleting one that never
 * existed.
 */
export async function DetachPaymentMethod(
  id: string,
  _idempotencyKey: string,
  provider?: string,
): Promise<void> {
  AssertMethodId(id);
  const { client } = GetAccount(provider);
  await Translating({ id, entity: "payment method" }, async () => {
    await ReadPaymentToken(client, id);
    await deleteToken(client, id);
  });
}
