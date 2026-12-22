import { type JsonObject, TextAt } from "./json";
import { NotFound, Unprocessable } from "./problems";
import type { Reply, SimRequest } from "./server";
import {
  NewCustomerId,
  NewTokenId,
  SimError,
  type SimState,
  type SimToken,
} from "./state";
import { TokenView } from "./views";
import setupFixture from "./fixtures/setup-token.json";

const CREATED = 201;
const OK = 200;
const BAD_REQUEST = 400;
const NO_CONTENT = 204;
const MAX_PAGE_SIZE = 5;
const MAX_PAGE = 10;
const CUSTOMER_ID = /^[0-9a-zA-Z_-]{7,36}$/;

/** `POST /v3/vault/setup-tokens`: PayPal answers a first-time payer with a new customer ID. */
export function CreateSetupToken(_state: SimState, request: SimRequest): Reply {
  const context = ["payment_source", "paypal", "experience_context"];
  if (!TextAt(request.body, ...context, "return_url")) {
    throw Unprocessable("MISSING_REQUIRED_PARAMETER");
  }
  const token: JsonObject = {
    ...structuredClone(setupFixture),
    id: NewTokenId(),
    customer: { id: NewCustomerId() },
  };
  return { status: CREATED, body: () => token };
}

/** `GET /v3/vault/payment-tokens`: five a page and ten pages at most. */
export function ListTokens(state: SimState, { query }: SimRequest): Reply {
  const customer = query.get("customer_id") ?? "";
  const size = Number(query.get("page_size") ?? MAX_PAGE_SIZE);
  const page = Number(query.get("page") ?? 1);
  const isValid =
    CUSTOMER_ID.test(customer) && size <= MAX_PAGE_SIZE && page <= MAX_PAGE;
  if (!isValid) throw new SimError(BAD_REQUEST, { name: "INVALID_REQUEST" });
  const all = [...state.tokens.values()].filter(
    (token) => token.customer === customer,
  );
  const shown = all.slice((page - 1) * size, page * size);
  const body: JsonObject = {
    customer: { id: customer },
    total_items: all.length,
    total_pages: Math.ceil(all.length / size),
    payment_tokens: shown.map((token) => TokenView(state, token)),
  };
  return { status: OK, body: () => body };
}

function findToken(state: SimState, id: string): SimToken {
  const token = state.tokens.get(id);
  if (!token) throw NotFound();
  return token;
}

export function GetToken(state: SimState, id: string): Reply {
  const token = findToken(state, id);
  return { status: OK, body: () => TokenView(state, token) };
}

/** `DELETE`: 204 whether or not the token existed, as no 404 is documented. */
export function DeleteToken(state: SimState, id: string): Reply {
  state.tokens.delete(id);
  return { status: NO_CONTENT };
}
