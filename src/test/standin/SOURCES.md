# Where the stand-in's behaviour comes from

Each behaviour below names the PayPal page or specification it follows, read on
2026-12-22. The specifications are the OpenAPI files of
[paypal-rest-api-specifications](https://github.com/paypal/paypal-rest-api-specifications)
at commit `1d6f9b9`. The last section lists what PayPal does not document, where
the stand-in had to choose.

## Orders

| Behaviour                                                                                                                                         | Source                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An order opened for a payer is `PAYER_ACTION_REQUIRED` with a link to send them to, and `COMPLETED` once captured                                 | [Save PayPal with the Orders API](https://developer.paypal.com/api/orders-v2/save-with-purchase/paypal)                                                                        |
| The payer has 6 hours to approve, and the caller to complete the order                                                                            | `checkout_orders_v2.json`, the order's `links`                                                                                                                                 |
| One capture, or one authorization, per order: `ORDER_ALREADY_CAPTURED`, `ORDER_ALREADY_AUTHORIZED`                                                | [Orders v2 errors](https://developer.paypal.com/api/rest/reference/orders/v2/errors/), capture and authorize                                                                   |
| `ORDER_NOT_APPROVED`, `ORDER_EXPIRED`, `ORDER_COMPLETED_OR_VOIDED`, `TOKEN_ID_NOT_FOUND`, and the refusals such as `INSTRUMENT_DECLINED`          | The same page. It lists `ORDER_EXPIRED` and `ORDER_COMPLETED_OR_VOIDED` for authorize only                                                                                     |
| `ACTION_DOES_NOT_MATCH_INTENT` for a capture of an order meant for authorization, and the reverse                                                 | The same page, and the example `capture_422_unprocessable_entity` of `checkout_orders_v2.json`                                                                                 |
| `MISMATCHED_VAULT_ID_TO_PAYMENT_SOURCE` for a vault token sent as another kind of source than it was saved from                                   | The errors page, capture and authorize                                                                                                                                         |
| A saved card needs `payment_type` in its `stored_credential`, `ONE_TIME` for the customer only                                                    | `checkout_orders_v2.json`, `card_stored_credential`                                                                                                                            |
| `PAYER_ACTION_REQUIRED` with a new link when the bank asks for the payer                                                                          | `checkout_orders_v2.json`, example `capture_422_payer_action_required_cib_psd2_sca_ba_in_sc`                                                                                   |
| `PATCH` replaces `intent` and `custom_id`, answers 204, and refuses a completed order                                                             | `checkout_orders_v2.json`, `PATCH /v2/checkout/orders/{id}`, and the errors page, patch                                                                                        |
| `reference_id` holds 256 characters and `custom_id` 255                                                                                           | `checkout_orders_v2.json`, `purchase_unit_request`                                                                                                                             |
| 400 for `INVALID_STRING_LENGTH`, `INVALID_PARAMETER_SYNTAX`, `MISSING_REQUIRED_PARAMETER` and `INVALID_PATCH_OPERATION`, and 422 for other issues | The errors page                                                                                                                                                                |
| An approved order nobody captured in time is canceled, with `CHECKOUT.PAYMENT-APPROVAL.REVERSED`                                                  | [Handle uncaptured payments](https://developer.paypal.com/v5/checkout/uncaptured-payments)                                                                                     |
| HUF, JPY and TWD take no decimals, every other listed currency takes two, and no other currency is accepted                                       | [Currency codes](https://developer.paypal.com/reference/currency-codes), and `DECIMALS_NOT_SUPPORTED`, `DECIMAL_PRECISION` and `CANNOT_BE_ZERO_OR_NEGATIVE` on the errors page |
| The languages of PayPal's page, each with its region                                                                                              | [Locale codes](https://developer.paypal.com/api/codes/locale), and `zh-CN` in `checkout_orders_v2.json`, `experience_context.locale`                                           |
| `CURRENCY_NOT_SUPPORTED`                                                                                                                          | [Troubleshooting Orders API errors](https://developer.paypal.com/api/rest/integration/orders-api/troubleshooting)                                                              |

## Payments

| Behaviour                                                                                                              | Source                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A capture above the authorized amount is refused with `MAX_CAPTURE_AMOUNT_EXCEEDED`                                    | `payments_payment_v2.json`, example `authorizations_capture_422_amount_limit_exceeded`                                                                                          |
| `AUTHORIZATION_VOIDED`, `AUTHORIZATION_ALREADY_CAPTURED`, `PREVIOUSLY_VOIDED`, `PENDING_CAPTURE`                       | [Payments v2](https://developer.paypal.com/api/payments/v2), errors                                                                                                             |
| An authorization is `PENDING` while under review and `DENIED` after a refusal, and no event names the refusal          | `payments_payment_v2.json`, `authorization_status`, and [Webhook event names](https://developer.paypal.com/api/rest/webhooks/event-names)                                       |
| `MAX_CAPTURE_COUNT_EXCEEDED` and `CAPTURED_AMOUNT_FULLY_REFUNDED`                                                      | `x-errors` of the [Payments v2 schema](https://developer.paypal.com/api/payments/v2/schema.json)                                                                                |
| A capture that cannot be refunded is refused with `REFUND_NOT_ALLOWED`                                                 | `x-errors` of the [Payments v2 schema](https://developer.paypal.com/api/payments/v2/schema.json). It does not say which captures, so the stand-in answers it for a declined one |
| A captured authorization cannot be voided                                                                              | `payments_payment_v2.json`, example `authorizations_void_422_already_captured`                                                                                                  |
| A void answers 200 with the authorization when the call prefers a representation                                       | `payments_payment_v2.json`, `POST …/void`, response 200                                                                                                                         |
| A refund above what is left is refused with `REFUND_AMOUNT_EXCEEDED`, and one after that with `CAPTURE_FULLY_REFUNDED` | `payments_payment_v2.json`, example `captures_refund_422_amount_exceeded`, and the Payments v2 errors                                                                           |
| A refund's `custom_id` holds 127 characters                                                                            | `payments_payment_v2.json`, `refund_request`                                                                                                                                    |
| The events about authorizations, captures and refunds                                                                  | `payments_payment_v2.json`, `components.callbacks`, and [Webhook event names](https://developer.paypal.com/api/rest/webhooks/event-names)                                       |

## Vault

| Behaviour                                                                  | Source                                                                                                                         |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| The first setup token of a payer comes with a customer ID PayPal generated | [Save PayPal with the Payment Method Tokens API](https://developer.paypal.com/api/payment-tokens/save-without-purchase/paypal) |
| A purchase saves the payer's account with `store_in_vault`                 | [Save PayPal with the Orders API](https://developer.paypal.com/api/orders-v2/save-with-purchase/paypal)                        |
| A customer ID holds 7 characters at least when tokens are listed           | `vault_payment_tokens_v3.json`, parameter `customer_id`                                                                        |
| Tokens are listed five a page and ten pages at most                        | `vault_payment_tokens_v3.json`, parameters `page_size` and `page`                                                              |
| A deletion answers 204, and no 404 is documented for it                    | `vault_payment_tokens_v3.json`, `DELETE /v3/vault/payment-tokens/{id}`                                                         |

## Every call

| Behaviour                                                                                  | Source                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A repeated `PayPal-Request-Id` answers 200 with the latest state of the first call         | [Idempotency](https://developer.paypal.com/api/rest/reference/idempotency), and `checkout_orders_v2.json`, response 200 of capture and authorize                                                          |
| Keys are kept 6 hours for orders, 3 hours for the vault and 45 days for payments           | `checkout_orders_v2.json` and `vault_payment_tokens_v3.json`, parameter `PayPal-Request-Id`, and [API requests](https://developer.paypal.com/api/rest/requests) for the 45 days of a refund               |
| Client credentials are exchanged for a token with a lifetime, which each call then carries | [Authentication](https://developer.paypal.com/api/rest/authentication)                                                                                                                                    |
| A webhook is signed over its ID, its time, the webhook ID and the CRC32 of the raw body    | [Integrate webhooks](https://developer.paypal.com/api/rest/webhooks/rest)                                                                                                                                 |
| An event is read back by its ID, with its type, its time and its resource                  | [Show event notification details](https://developer.paypal.com/api/webhooks/v1/webhooks-events-get), and `notifications_webhooks_v1.json`, `GET /v1/notifications/webhooks-events/{event_id}`             |
| An event ID holds 50 characters, hyphens included                                          | The same specification, parameter `event_id`. Its pattern has no hyphen, but the event of Integrate webhooks and its `self` link have one                                                                 |
| An event that PayPal does not hold is refused with `INVALID_RESOURCE_ID`                   | [Webhooks v1 errors](https://developer.paypal.com/api/webhooks/v1/errors/invalid_resource_id)                                                                                                             |
| An event stays readable longer than the 3 days PayPal delivers it for                      | [Webhooks Events dashboard](https://developer.paypal.com/api/rest/webhooks/events-dashboard), which lists the last 30 days, and [Webhooks](https://developer.paypal.com/api/rest/webhooks) for the 3 days |
| A simulated event belongs to no app                                                        | [Webhooks simulator](https://developer.paypal.com/api/rest/webhooks/simulator)                                                                                                                            |
| The certificate is at `/v1/notifications/certs/` on a PayPal host                          | The sample request of the same page                                                                                                                                                                       |

## The fixtures

Every file in `fixtures/` keeps the fields of one of PayPal's published examples
that the stand-in does not build itself. The identifiers in them are PayPal's
samples, not those of an account.

| Files                                                        | Source                                          |
| ------------------------------------------------------------ | ----------------------------------------------- |
| `order.json`, `order-422-*.json`, `authorization.json`       | Examples of `checkout_orders_v2.json`           |
| `capture.json`                                               | Examples of `payments_payment_v2.json`          |
| `event-authorization-*`, `event-capture-*`, `event-refund-*` | Callback examples of `payments_payment_v2.json` |
| `event-approval-reversed.json`                               | Handle uncaptured payments                      |
| `order-created.json`, `order-vaulted.json`                   | Save PayPal with the Orders API                 |
| `setup-token.json`, `payment-tokens.json`                    | Save PayPal with the Payment Method Tokens API  |

## What PayPal does not document

A run on a real account checks these first.

- The body of `CHECKOUT.ORDER.APPROVED`. PayPal names the event without an
  example, so the stand-in wraps the order in the envelope of its other events.
- The body of `CUSTOMER.DISPUTE.CREATED`. The test builds one from the dispute of
  `customer_disputes_v1.json`.
- The status of the answer for an event ID PayPal does not hold. The errors page
  names `INVALID_RESOURCE_ID` alone. The stand-in answers 404, and the module also
  accepts the name under another status.
- Whether an event can be read as soon as it is delivered. If it cannot, the module
  refuses the delivery, and PayPal sends it again.
- Whether an order shows a capture or an authorization as soon as its event is delivered. If it does not,
  the module leaves the delivery to be sent again.
- The status of an order after `CHECKOUT.PAYMENT-APPROVAL.REVERSED`. The page says
  PayPal cancels it, so the stand-in makes it `VOIDED`.
- Whether reading an order still waiting for its payer gives `create_time`. The
  specification makes it optional, and PayPal's examples of a
  `PAYER_ACTION_REQUIRED` order leave it out. The stand-in gives it.
- A `PATCH` of an order still waiting for its payer. The specification names
  `CREATED` and `APPROVED` orders only. The stand-in accepts it.
- A `PATCH` of `intent` after a refused capture. The stand-in accepts it.
- What a refused call leaves behind its `PayPal-Request-Id`. The stand-in keeps
  successes only and carries out a refused call again.
- How long a customer ID outlives a setup token nobody used. The stand-in keeps it.
- Whether a customer ID, or a token, that PayPal does not know lists nothing or
  fails. The stand-in lists nothing.
- How long capture and void keys are kept. Only the 45 days of a refund are
  documented, and the stand-in applies them to the three.
