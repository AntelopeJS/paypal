import type { PaymentLocale } from "@antelopejs/interface-payment";

import { LookUp } from "./lookup";
import type { PayPalPaymentToken } from "./resources";

export interface Approval {
  returnUrl: string;
  cancelUrl: string;
  locale?: PaymentLocale;
  /** The customer to save the payer's PayPal account for. */
  saveFor?: string;
}

interface ExperienceContext {
  return_url: string;
  cancel_url: string;
  user_action: "PAY_NOW";
  locale?: string;
}

interface WalletAttributes {
  customer: { id: string };
  vault: { store_in_vault: "ON_SUCCESS"; usage_type: "MERCHANT" };
}

interface StoredCredential {
  payment_initiator: "CUSTOMER" | "MERCHANT";
  usage: "SUBSEQUENT";
}

interface TypedCredential extends StoredCredential {
  payment_type: "ONE_TIME" | "UNSCHEDULED";
}

interface SavedCard {
  vault_id: string;
  stored_credential: TypedCredential;
}

interface Wallet {
  experience_context?: ExperienceContext;
  attributes?: WalletAttributes;
  vault_id?: string;
  stored_credential?: StoredCredential;
}

export type PaymentSource =
  | { apple_pay: SavedCard }
  | { card: SavedCard }
  | { venmo: { vault_id: string } }
  | { paypal: Wallet };

/**
 * PayPal takes a language with a region, and picks the payer's own language
 * without one. A locale missing here is one PayPal has no page in.
 */
const PAYPAL_LOCALES: Partial<Record<PaymentLocale, string>> = {
  cs: "cs-CZ",
  da: "da-DK",
  de: "de-DE",
  el: "el-GR",
  en: "en-US",
  "en-GB": "en-GB",
  es: "es-ES",
  fi: "fi-FI",
  fr: "fr-FR",
  "fr-CA": "fr-CA",
  hu: "hu-HU",
  id: "id-ID",
  it: "it-IT",
  ja: "ja-JP",
  ko: "ko-KR",
  nb: "no-NO",
  nl: "nl-NL",
  pl: "pl-PL",
  pt: "pt-PT",
  "pt-BR": "pt-BR",
  ru: "ru-RU",
  sk: "sk-SK",
  sv: "sv-SE",
  th: "th-TH",
  zh: "zh-CN",
  "zh-HK": "zh-HK",
  "zh-TW": "zh-TW",
};

export function WalletApproval(approval: Approval): PaymentSource {
  return {
    paypal: {
      experience_context: {
        return_url: approval.returnUrl,
        cancel_url: approval.cancelUrl,
        user_action: "PAY_NOW",
        locale: LookUp(PAYPAL_LOCALES, approval.locale ?? "auto"),
      },
      attributes: approval.saveFor
        ? {
            customer: { id: approval.saveFor },
            vault: { store_in_vault: "ON_SUCCESS", usage_type: "MERCHANT" },
          }
        : undefined,
    },
  };
}

/** PayPal refuses a vault token sent as another kind of source than it was saved from. */
export function SavedMethod(
  token: PayPalPaymentToken,
  isPayerPresent: boolean,
): PaymentSource {
  const { apple_pay, card, venmo } = token.payment_source ?? {};
  const vault_id = token.id;
  const stored_credential: StoredCredential = {
    payment_initiator: isPayerPresent ? "CUSTOMER" : "MERCHANT",
    usage: "SUBSEQUENT",
  };
  const saved: SavedCard = {
    vault_id,
    stored_credential: {
      ...stored_credential,
      payment_type: isPayerPresent ? "ONE_TIME" : "UNSCHEDULED",
    },
  };
  if (card) return { card: saved };
  if (apple_pay) return { apple_pay: saved };
  if (venmo) return { venmo: { vault_id } };
  return { paypal: { vault_id, stored_credential } };
}
