---
name: paypal
description: The AntelopeJS PayPal module — implements @antelopejs/interface-payment on PayPal's Orders v2, Payments v2 and payment method tokens v3 (checkout on PayPal's page, authorize/capture, refunds, saved PayPal accounts charged off-session, locally verified webhooks). Use when wiring "@antelopejs/paypal" into a project, configuring its client ID, secret, environment or webhook ID, adding subscriptions on PayPal, or debugging a PayPal order that was approved but never captured, a decline, a refund or a webhook through the payment interface.
category: antelopejs-module
tags: [payment, paypal, checkout, webhook, antelopejs]
---

# paypal

Implements the payment interface on PayPal. Consumers code against
`@antelopejs/interface-payment` (see its skill); this module is what you wire.

## Wiring

```ts
modules: {
  payments: {
    source: { type: "package", package: "@antelopejs/paypal" },
    config: {
      clientId: "…",             // the REST app, PayPal Developer Dashboard
      clientSecret: "…",
      environment: "sandbox",    // default; "production" takes real money
      webhookId: "…",            // the ID PayPal gave the webhook
    },
  },
}
```

Optional: `accounts` (more accounts for the trailing `provider` argument),
`timeoutMs`, `baseUrl`. No Redis, no API module.

For subscriptions, wire `@antelopejs/payment-subscriptions` beside it with
`guaranteedReplayMs: 18000000` (5 hours): PayPal keeps an order's idempotency
key for 6 hours, and a key replayed later charges again.

## What differs from Stripe

- **PayPal does not capture an approved order; this module does**, when the
  `CHECKOUT.ORDER.APPROVED` webhook arrives or when `GetCheckoutSession`,
  `GetPayment` or `CapturePayment` first reads it. Without that webhook, a payer
  who approves and closes the tab is never charged.
- A payment is a PayPal order, so a session and its payment share one ID.
- `CreatePayment` without a `paymentMethod` needs a `returnUrl` and comes back
  `requires_action`.
- `savePaymentMethod` needs a `customer` and a payer who approves. It cannot be
  combined with `offSession` or `paymentMethod`.
- A customer is an ID only. Email, name and metadata are dropped, `GetCustomer`
  echoes any well-formed ID, and a deletion is remembered by the process only.
- Saved methods have `createdAt` 0.
- Metadata, customer and method share 207 characters of the order's `custom_id`;
  a refund has 127 in base64. More throws `INVALID_STRING_LENGTH`.
- HUF and TWD take no fraction (`DECIMALS_NOT_SUPPORTED`). PayPal takes no
  three-decimal currency (`CURRENCY_NOT_SUPPORTED`).
- PayPal sends no webhook for a payer who never approves. Keep the `expiresAt` of
  `CreateCheckoutSession` and compare it with the clock: `GetCheckoutSession`
  leaves it out when PayPal gives no creation time.

## Webhooks

Subscribe the event types listed in `docs/4.webhooks.md`, and call
`VerifyWebhook({ body: rawBody, headers })` from your route. The signature is
checked locally with a certificate downloaded from a `paypal.com` host only.
PayPal signs a CRC32 of the body, which a forged body can match, so the module
takes only the event ID from the body and reads the event back from PayPal: one
more API call per handled delivery. Never act on the body yourself.
`VerifyWebhook` can reject with a plain `PaymentError` during an outage, or after
`timeoutMs` in all: answer 5xx and PayPal delivers again, up to 25 times over 3
days. De-duplicate on `event.id`.

## Debugging

- Approved but unpaid: the webhook is not subscribed to
  `CHECKOUT.ORDER.APPROVED`, or your route answers 2xx when `VerifyWebhook`
  rejects.
- Every delivery refused: `webhookId` is missing or belongs to another webhook, or
  the body was parsed before it was verified.
- `PayPal holds no event …`: the event came from the webhooks simulator, or
  `clientId` belongs to another app than the webhook.
- `failure.providerCode` is PayPal's issue (`INSTRUMENT_DECLINED`,
  `TRANSACTION_REFUSED`, …). Error messages carry PayPal's `debug_id`.
- `CreateCustomer` refused: the app does not have **Vault** turned on.

## Testing

`pnpm test` runs against a stand-in built from PayPal's documentation. Set
`PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET` (plus `PAYPAL_TEST_METHOD` for the
charge tests) to run the conformance suite against the sandbox. See
`docs/5.testing.md`.
