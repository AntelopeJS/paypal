# paypal

The AntelopeJS module that implements `@antelopejs/interface-payment` on PayPal's Orders v2, Payments v2 and payment method tokens v3, published as `@antelopejs/paypal`.

## Layout

- `src/implementations/payment/` implements the interface; `src/config.ts` holds the module config. `orders.ts` is the only file that completes or closes an order, and `record.ts` defines what the module keeps in an order's `custom_id`.
- `src/test/` holds the suites, compiled with the package and run from `dist/test`. `src/test/antelope.test.ts` is the `antelopeJs.test` config that `ajs module test` reads. `src/test/standin/` is the local HTTP stand-in for PayPal, and its `SOURCES.md` names the PayPal page behind each behaviour.
- `test/renewal-probe/` is a private module the renewal test loads by path. Nothing imports it, so do not delete it as dead code.
- `docs/` and `skills/` ship in the npm package. When a change alters behaviour or config, update the matching doc page and `skills/paypal/SKILL.md`.

## Versioning

- Every `@antelopejs/*` range uses `~` on the newest minor on npm. The `dependency:ranges` step of `pnpm run checks` enforces it.
- `@antelopejs/interface-payment` (a dependency) moves to the next minor only after this module implements what that minor adds.
- `@antelopejs/payment-subscriptions` (a devDependency, loaded by the renewal test) stays on a release built against the same interface versions as this module.

## Tests

- `pnpm test` builds `dist` once, then runs `ajs module test .`. The setup starts the stand-in and an in-memory MongoDB 8.0.8, and loads `@antelopejs/payment-subscriptions` for the renewal test. The first run downloads the MongoDB binary, so it needs network access.
- Without `PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET`, the suites run against the stand-in. CI sets neither.
- `src/test/exclusions.test.ts` skips one conformance test by name in every run; `saved-methods.test.ts` covers the same flow.

<!-- antelopejs-guardrails:start -->
<!-- Managed by @antelopejs/tooling-configs. `antelopejs-sync` rewrites everything between these markers; write repository-specific guidance outside them. -->

## Guardrails

CI runs `pnpm run checks` in full on every pull request and reports what failed. The commit hook formats and lints the staged files. Locally, check only what you touched, one test file and not the suite, as the [`verify-changes`](.agents/skills/verify-changes/SKILL.md) skill says.

### Comments

Say it in code: a constraint in a type, a lint rule or a test, a public item's contract in TSDoc. Other comments are lint directives naming their rules, `@ts-expect-error <reason>`, `SAFETY: <reason>` above a type assertion, and license or tool directives. A reason states what the code does now.

### Tests

Each test names the wrong implementation it fails on, or is deleted. Drive behaviour through the public interface. An invariant over many files is a lint rule.

### Review

No tool checks these:

- A type guard checks the nested elements and values it claims.
- A no-upward import rule rejects same-tier peers; probe it with an import.
- A finding only an evasion or a patched internal can trigger goes under Attention and never blocks.

### Suppressions

`guardrails.suppressions.json` caps lint directives, `@ts-expect-error`, `SAFETY:` comments and rules a lint config turns off. Over a cap, fix the code or remove another suppression of that kind; only the operator raises a number. After removing suppressions, run `pnpm run suppressions:update` and commit the file.

### Budgets

`guardrails.budgets.json` holds performance budgets, every number a ceiling the tests read. Bring a measurement back under its budget; a pull request that raises one fails `checks` unless a commit message or the pull request body has a `Budget-Raise: <reason>` line.

<!-- antelopejs-guardrails:end -->
