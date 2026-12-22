import { type JsonObject, IsJsonObject } from "./json";
import { SimError } from "./state";
import deniedFixture from "./fixtures/order-422-denied.json";
import payerActionFixture from "./fixtures/order-422-payer-action.json";

const INVALID = 400;
const UNPROCESSABLE = 422;
const NOT_FOUND = 404;
const APPROVAL_PAGE = "https://www.sandbox.paypal.com/checkoutnow?token=";

export function ApprovalUrl(order: string): string {
  return `${APPROVAL_PAGE}${order}`;
}

/** A 422 with one issue, in the shape of PayPal's example of a denied payment. */
export function Unprocessable(issue: string): SimError {
  const body: JsonObject = structuredClone(deniedFixture);
  return new SimError(UNPROCESSABLE, {
    ...body,
    details: [{ issue, description: `Stand-in: ${issue}` }],
    links: [],
  });
}

/** A 400 with one issue, for a request that does not match PayPal's schema. */
export function Invalid(issue: string): SimError {
  return new SimError(INVALID, {
    name: "INVALID_REQUEST",
    message:
      "Request is not well-formed, syntactically incorrect, or violates schema.",
    debug_id: "stand-in",
    details: [{ issue }],
  });
}

export function PayerActionRequired(order: string): SimError {
  const body: JsonObject = structuredClone(payerActionFixture);
  const links = payerActionFixture.links.map((link) =>
    link.rel === "payer-action" ? { ...link, href: ApprovalUrl(order) } : link,
  );
  return new SimError(UNPROCESSABLE, { ...body, links });
}

export function NotFound(): SimError {
  return new SimError(NOT_FOUND, {
    name: "RESOURCE_NOT_FOUND",
    message: "The specified resource does not exist.",
    debug_id: "stand-in",
    details: [{ issue: "INVALID_RESOURCE_ID" }],
  });
}

/** A documented answer, copied as it stands. */
export function Documented(fixture: JsonObject): SimError {
  const body = structuredClone(fixture);
  return new SimError(UNPROCESSABLE, IsJsonObject(body) ? body : {});
}
