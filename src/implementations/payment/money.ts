import { type Amount, PaymentError } from "@antelopejs/interface-payment";

import type { PayPalMoney } from "./resources";

const DEFAULT_DECIMALS = 2;

/** ISO 4217 minor units, for the currencies that do not have two. */
const DECIMALS = new Map<string, number>([
  ...[
    "BIF",
    "CLP",
    "DJF",
    "GNF",
    "ISK",
    "JPY",
    "KMF",
    "KRW",
    "PYG",
    "RWF",
    "UGX",
    "UYI",
    "VND",
    "VUV",
    "XAF",
    "XOF",
    "XPF",
  ].map((code): [string, number] => [code, 0]),
  ...["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"].map(
    (code): [string, number] => [code, 3],
  ),
]);

/** Currencies ISO 4217 divides into hundredths and PayPal takes whole. */
const WHOLE_AT_PAYPAL = new Set(["HUF", "TWD"]);

function decimalsOf(currency: string): number {
  return DECIMALS.get(currency) ?? DEFAULT_DECIMALS;
}

/**
 * Writes an amount in minor units as PayPal's decimal string.
 *
 * @throws PaymentError if the amount is not a whole number of minor units, or
 *   has a fraction in a currency PayPal takes no decimals in
 */
export function ToMoney(amount: Amount): PayPalMoney {
  const currency = amount.currency.toUpperCase();
  if (!Number.isSafeInteger(amount.value) || amount.value < 0) {
    throw new PaymentError(
      `An amount is a whole number of minor units, not ${amount.value}`,
    );
  }
  const decimals = decimalsOf(currency);
  const digits = String(amount.value).padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals);
  if (!WHOLE_AT_PAYPAL.has(currency)) {
    return {
      currency_code: currency,
      value: decimals > 0 ? `${whole}.${fraction}` : whole,
    };
  }
  if (Number(fraction) !== 0) {
    throw new PaymentError(
      `PayPal takes no decimals in ${currency}: ${whole}.${fraction} cannot be charged`,
      "DECIMALS_NOT_SUPPORTED",
    );
  }
  return { currency_code: currency, value: whole };
}

/** Reads PayPal's decimal string back into minor units. */
export function ToAmount(money: PayPalMoney): Amount {
  const decimals = decimalsOf(money.currency_code);
  const [whole = "0", fraction = ""] = money.value.split(".");
  const minor = fraction.padEnd(decimals, "0").slice(0, decimals);
  return {
    value: Number(`${whole}${minor}`),
    currency: money.currency_code,
  };
}
