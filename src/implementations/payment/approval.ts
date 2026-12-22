import type { PaymentLocale } from "@antelopejs/interface-payment";

/** What a payment that sends the payer to PayPal asks of the approval page. */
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

/** The `payment_source` of an order: a payer about to approve, or a saved method. */
export interface PaymentSource {
  paypal: {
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

/** The PayPal wallet as an order's payment source, before the payer approves. */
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

/** A saved method as the payment source an order is completed with. */
export function SavedWallet(
  method: string,
  isPayerPresent: boolean,
): PaymentSource {
  return {
    paypal: {
      vault_id: method,
      stored_credential: {
        payment_initiator: isPayerPresent ? "CUSTOMER" : "MERCHANT",
        usage: "SUBSEQUENT",
      },
    },
  };
}
