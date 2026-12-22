import { type JsonObject, type JsonValue, TextAt } from "./json";
import { Invalid, Unprocessable } from "./problems";
import type { SimMoney } from "./state";

const VALUE = /^(\d+)(?:\.(\d+))?$/;
const WHOLE = new Set(["HUF", "JPY", "TWD"]);
const HUNDREDTHS = new Set([
  "AUD",
  "BRL",
  "CAD",
  "CHF",
  "CNY",
  "CZK",
  "DKK",
  "EUR",
  "GBP",
  "HKD",
  "ILS",
  "MXN",
  "MYR",
  "NOK",
  "NZD",
  "PHP",
  "PLN",
  "SEK",
  "SGD",
  "THB",
  "USD",
]);

/** Reads a `{ currency_code, value }`, refusing what the currency table rules out. */
export function ParseMoney(value: JsonValue | undefined): SimMoney {
  const currency = TextAt(value, "currency_code") ?? "";
  const [, whole = "", fraction = ""] =
    VALUE.exec(TextAt(value, "value") ?? "") ?? [];
  if (!whole) throw Invalid("INVALID_PARAMETER_SYNTAX");
  const isWhole = WHOLE.has(currency);
  if (!isWhole && !HUNDREDTHS.has(currency)) {
    throw Unprocessable("CURRENCY_NOT_SUPPORTED");
  }
  if (isWhole && fraction) throw Unprocessable("DECIMALS_NOT_SUPPORTED");
  const decimals = isWhole ? 0 : 2;
  if (fraction.length > decimals) throw Unprocessable("DECIMAL_PRECISION");
  const units = Number(`${whole}${fraction.padEnd(decimals, "0")}`);
  if (units === 0) throw Unprocessable("CANNOT_BE_ZERO_OR_NEGATIVE");
  return { currency, units, decimals };
}

export function MoneyView(money: SimMoney): JsonObject {
  return {
    currency_code: money.currency,
    value: (money.units / 10 ** money.decimals).toFixed(money.decimals),
  };
}
