import type { PaymentLocale } from "@antelopejs/interface-payment";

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

/** Holds one source, under the kind PayPal knows it by. */
export interface PaymentSource {
  apple_pay?: SavedCard;
  card?: SavedCard;
  venmo?: { vault_id: string };
  paypal?: {
    experience_context?: ExperienceContext;
    attributes?: WalletAttributes;
    vault_id?: string;
    stored_credential?: StoredCredential;
  };
}

/**
 * PayPal documents a five-character BCP 47 code, and falls back to the payer's
 * own language without one, so only a locale naming its region is sent.
 */
const PAYPAL_LOCALE = /^[a-z]{2}-[A-Z]{2}$/;

export function WalletApproval(approval: Approval): PaymentSource {
  const locale = approval.locale ?? "";
  return {
    paypal: {
      experience_context: {
        return_url: approval.returnUrl,
        cancel_url: approval.cancelUrl,
        user_action: "PAY_NOW",
        locale: PAYPAL_LOCALE.test(locale) ? locale : undefined,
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
