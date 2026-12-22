<a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration src="./.github/readme/strip.svg" width="100%" alt="PROVIDER · PAYPAL: part of AntelopeJS, hexagonal architecture beyond your own code. A glowing button reads Star AntelopeJS."></a>

<div align="center">

# `@antelopejs/paypal`

<a href="https://www.npmjs.com/package/@antelopejs/paypal"><img data-illustration alt="npm" src="https://img.shields.io/npm/v/@antelopejs/paypal?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="./LICENSE"><img data-illustration alt="License" src="https://img.shields.io/npm/l/@antelopejs/paypal?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="https://discord.gg/g4pFt6eXqu"><img data-illustration alt="Discord" src="https://img.shields.io/badge/Discord-18181B?logo=discord&style=for-the-badge&color=000000"></a> <a href="./docs"><img data-illustration alt="Documentation" src="https://img.shields.io/badge/Docs-18181B?style=for-the-badge&color=000000"></a> <a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration alt="Star AntelopeJS" src="https://img.shields.io/github/stars/AntelopeJS/antelopejs?label=Star%20AntelopeJS&style=for-the-badge&labelColor=000000&color=000000&logo=github"></a>

**The PayPal provider for AntelopeJS. It implements portable payments on PayPal's Orders, Payments and payment method tokens APIs.**

[Interfaces](#interfaces) · [Configuration](#configuration) · [All interfaces and providers](https://github.com/AntelopeJS/antelopejs#ecosystem)

</div>

PayPal payments for AntelopeJS. This module implements
`@antelopejs/interface-payment` on PayPal's Orders v2, Payments v2 and payment
method tokens v3. It covers checkout on PayPal's page, authorize and capture,
refunds, saved PayPal accounts charged off-session, and signed webhooks.

## Install

```bash
ajs project modules add @antelopejs/paypal
```

## Interfaces

| Name    | Install command                  |                                                                  |
| ------- | -------------------------------- | ---------------------------------------------------------------- |
| Payment | `ajs module imports add payment` | [Documentation](https://github.com/AntelopeJS/interface-payment) |

The module adds no PayPal-specific interface, and it declines no call of the
payment interface.

### Subscriptions

Wire `@antelopejs/payment-subscriptions` beside this module for
`@antelopejs/interface-subscriptions`. Each renewal it fires reaches PayPal as a
merchant-initiated charge of the saved account. Set its `guaranteedReplayMs` to
`18000000` (5 hours): PayPal keeps an order's idempotency key for 6 hours.

## Configuration

```json
{
  "clientId": "the REST app's client ID",
  "clientSecret": "the REST app's client secret",
  "environment": "sandbox",
  "webhookId": "the ID of the webhook registered for this account"
}
```

| Field          | Required     | Meaning                                                                                                                                                                                   |
| -------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clientId`     | Yes          | The client ID of the REST app, from the PayPal Developer Dashboard.                                                                                                                       |
| `clientSecret` | Yes          | The client secret of the same app.                                                                                                                                                        |
| `environment`  | No           | `sandbox` (default) or `production`. An account takes real money only when it says so.                                                                                                    |
| `webhookId`    | For webhooks | The ID PayPal gave the webhook. Without it, `VerifyWebhook` refuses every delivery.                                                                                                       |
| `baseUrl`      | No           | Replaces the API host of the environment, for a proxy or a local stand-in.                                                                                                                |
| `accounts`     | No           | More accounts, keyed by the name callers pass as the interface's trailing `provider` argument. Each takes the fields above. `timeoutMs` is set once, at the top level, for every account. |
| `timeoutMs`    | No           | How long one HTTP exchange with PayPal may take, in milliseconds. Default `30000` (30 seconds).                                                                                           |

## Behaviour worth knowing

- **This module captures the payment, not PayPal.** It does so when the
  `CHECKOUT.ORDER.APPROVED` webhook arrives, or when `GetCheckoutSession`,
  `GetPayment` or `CapturePayment` first reads the approved payment. Without that
  webhook, a payer who approves and closes the tab is not charged.
  [Payments](./docs/2.payments.md) explains it.
- **A payment is a PayPal order**, so a session and its payment have the same
  identifier.
- **A customer is an identifier and nothing else.** PayPal keeps no email, name
  or metadata, and it has no record of a deleted customer. See
  [Customers and saved methods](./docs/3.customers-and-methods.md).
- **A `CreatePayment` key works for 6 hours.** After that, PayPal has forgotten it,
  and a retry charges the saved method again.
- **The module has not run against a real PayPal account yet.** Its tests run
  against a stand-in built from PayPal's documentation. [Testing](./docs/5.testing.md)
  says how to run them on a sandbox account.

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                         | Supported | Tested with |
| ------------------------------- | --------- | ----------- |
| `@antelopejs/interface-core`    | `~0.5.1`  | `0.5.5`     |
| `@antelopejs/interface-payment` | `~0.2.1`  | `0.2.4`     |

<!-- antelopejs-docs-compat:end -->

## Part of AntelopeJS

This package belongs to [AntelopeJS](https://github.com/AntelopeJS/antelopejs), the TypeScript framework where modules depend on contracts and the application chooses the provider. The open-source back office [AntelopeJS DMS](https://github.com/AntelopeJS/dms) is built on it.

<!-- antelopejs-framework-modules:start -->

| Area         | Contracts                                                                                                                                                                                                                                                                                                                                                                                                                  | Providers                                                                                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API          | [`interface-api`](https://github.com/AntelopeJS/interface-api) · [`interface-api-util`](https://github.com/AntelopeJS/interface-api-util) · [`interface-data-api`](https://github.com/AntelopeJS/interface-data-api)                                                                                                                                                                                                       | [`api`](https://github.com/AntelopeJS/api)                                                                                                                                                                                                          |
| Auth         | [`interface-auth`](https://github.com/AntelopeJS/interface-auth)                                                                                                                                                                                                                                                                                                                                                           | [`auth-jwt`](https://github.com/AntelopeJS/auth-jwt)                                                                                                                                                                                                |
| Database     | [`interface-database`](https://github.com/AntelopeJS/interface-database) · [`interface-database-decorators`](https://github.com/AntelopeJS/interface-database-decorators) · [`interface-database-catalog`](https://github.com/AntelopeJS/interface-database-catalog) · [`interface-mongodb`](https://github.com/AntelopeJS/interface-mongodb) · [`interface-rethinkdb`](https://github.com/AntelopeJS/interface-rethinkdb) | [`postgres`](https://github.com/AntelopeJS/postgres) · [`mysql`](https://github.com/AntelopeJS/mysql) · [`mongodb`](https://github.com/AntelopeJS/mongodb) · [`rethinkdb`](https://github.com/AntelopeJS/rethinkdb)                                 |
| Redis        | [`interface-redis`](https://github.com/AntelopeJS/interface-redis) · [`interface-redis-scheduler`](https://github.com/AntelopeJS/interface-redis-scheduler)                                                                                                                                                                                                                                                                | [`redis`](https://github.com/AntelopeJS/redis)                                                                                                                                                                                                      |
| Email        | [`interface-email`](https://github.com/AntelopeJS/interface-email)                                                                                                                                                                                                                                                                                                                                                         | [`nodemailer`](https://github.com/AntelopeJS/nodemailer) · [`brevo`](https://github.com/AntelopeJS/brevo)                                                                                                                                           |
| File storage | [`interface-file-storage`](https://github.com/AntelopeJS/interface-file-storage)                                                                                                                                                                                                                                                                                                                                           | [`file-storage-local`](https://github.com/AntelopeJS/file-storage-local) · [`file-storage-s3`](https://github.com/AntelopeJS/file-storage-s3)                                                                                                       |
| Payments     | [`interface-payment`](https://github.com/AntelopeJS/interface-payment) · [`interface-subscriptions`](https://github.com/AntelopeJS/interface-subscriptions) · [`interface-stripe`](https://github.com/AntelopeJS/interface-stripe)                                                                                                                                                                                         | [`stripe`](https://github.com/AntelopeJS/stripe) · [`mollie`](https://github.com/AntelopeJS/mollie) · [`checkout-com`](https://github.com/AntelopeJS/checkout-com) · [`payment-subscriptions`](https://github.com/AntelopeJS/payment-subscriptions) |

<!-- antelopejs-framework-modules:end -->

## License

This project uses the Apache License 2.0. The [LICENSE](LICENSE) file has the
full text.
