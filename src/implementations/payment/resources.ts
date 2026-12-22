import {
  type Guard,
  IsCount,
  IsText,
  ListOf,
  ObjectWith,
  Optional,
} from "./guards";

/** The parts of PayPal's resources this module reads, each with its guard. */
export interface PayPalMoney {
  currency_code: string;
  value: string;
}

export interface PayPalLink {
  href: string;
  rel: string;
}

interface RelatedIds {
  order_id?: string;
}

interface SupplementaryData {
  related_ids?: RelatedIds;
}

export interface PayPalAuthorization {
  id: string;
  status: string;
  amount?: PayPalMoney;
  supplementary_data?: SupplementaryData;
  links?: PayPalLink[];
}

export interface PayPalCapture extends PayPalAuthorization {
  status_details?: { reason?: string };
}

export interface PayPalRefund {
  id: string;
  status: string;
  amount: PayPalMoney;
  custom_id?: string;
  status_details?: { reason?: string };
  create_time?: string;
  links?: PayPalLink[];
}

interface PayPalPayments {
  authorizations?: PayPalAuthorization[];
  captures?: PayPalCapture[];
  refunds?: PayPalRefund[];
}

export interface PayPalPurchaseUnit {
  reference_id?: string;
  custom_id?: string;
  amount?: PayPalMoney;
  payments?: PayPalPayments;
}

interface PayPalVault {
  id?: string;
  customer?: { id?: string };
}

interface PayPalWallet {
  attributes?: { vault?: PayPalVault };
}

export interface PayPalOrder {
  id: string;
  status: string;
  intent?: string;
  create_time?: string;
  payment_source?: { paypal?: PayPalWallet };
  purchase_units?: PayPalPurchaseUnit[];
  links?: PayPalLink[];
}

/** Read only for which of them a token names. */
interface PayPalVaultedWallet {
  email_address?: string;
}

interface PayPalVaultedCard {
  brand?: string;
  last_digits?: string;
  expiry?: string;
}

export interface PayPalPaymentToken {
  id: string;
  customer?: { id?: string };
  payment_source?: {
    paypal?: PayPalVaultedWallet;
    venmo?: PayPalVaultedWallet;
    apple_pay?: PayPalVaultedWallet;
    card?: PayPalVaultedCard;
  };
}

export interface PayPalPaymentTokens {
  total_pages?: number;
  payment_tokens?: PayPalPaymentToken[];
}

interface PayPalSetupToken {
  id: string;
  customer: { id: string };
}

export interface PayPalDispute {
  dispute_id: string;
  create_time?: string;
  reason?: string;
  dispute_amount?: PayPalMoney;
  disputed_transactions?: { seller_transaction_id?: string }[];
}

export interface PayPalEvent {
  id: string;
  event_type: string;
  create_time?: string;
  /** Checked against the shape its event type calls for before use. */
  resource: { id?: string; order_id?: string };
}

const IsMoney = ObjectWith<PayPalMoney>({
  currency_code: IsText,
  value: IsText,
});

export const IsLinks = ListOf(
  ObjectWith<PayPalLink>({ href: IsText, rel: IsText }),
);

const IsSupplementaryData = ObjectWith<SupplementaryData>({
  related_ids: Optional(ObjectWith<RelatedIds>({ order_id: Optional(IsText) })),
});

const IsStatusDetails = ObjectWith<{ reason?: string }>({
  reason: Optional(IsText),
});

export const IsAuthorization = ObjectWith<PayPalAuthorization>({
  id: IsText,
  status: IsText,
  amount: Optional(IsMoney),
  supplementary_data: Optional(IsSupplementaryData),
  links: Optional(IsLinks),
});

export const IsCapture = ObjectWith<PayPalCapture>({
  id: IsText,
  status: IsText,
  amount: Optional(IsMoney),
  supplementary_data: Optional(IsSupplementaryData),
  links: Optional(IsLinks),
  status_details: Optional(IsStatusDetails),
});

export const IsRefund = ObjectWith<PayPalRefund>({
  id: IsText,
  status: IsText,
  amount: IsMoney,
  custom_id: Optional(IsText),
  status_details: Optional(IsStatusDetails),
  create_time: Optional(IsText),
  links: Optional(IsLinks),
});

const IsPurchaseUnit = ObjectWith<PayPalPurchaseUnit>({
  reference_id: Optional(IsText),
  custom_id: Optional(IsText),
  amount: Optional(IsMoney),
  payments: Optional(
    ObjectWith<PayPalPayments>({
      authorizations: Optional(ListOf(IsAuthorization)),
      captures: Optional(ListOf(IsCapture)),
      refunds: Optional(ListOf(IsRefund)),
    }),
  ),
});

const IsCustomerRef = ObjectWith<{ id?: string }>({ id: Optional(IsText) });

const IsWallet = ObjectWith<PayPalWallet>({
  attributes: Optional(
    ObjectWith<{ vault?: PayPalVault }>({
      vault: Optional(
        ObjectWith<PayPalVault>({
          id: Optional(IsText),
          customer: Optional(IsCustomerRef),
        }),
      ),
    }),
  ),
});

export const IsOrder = ObjectWith<PayPalOrder>({
  id: IsText,
  status: IsText,
  intent: Optional(IsText),
  create_time: Optional(IsText),
  payment_source: Optional(
    ObjectWith<{ paypal?: PayPalWallet }>({ paypal: Optional(IsWallet) }),
  ),
  purchase_units: Optional(ListOf(IsPurchaseUnit)),
  links: Optional(IsLinks),
});

const IsVaultedWallet = ObjectWith<PayPalVaultedWallet>({
  email_address: Optional(IsText),
});

const IsTokenSource: Guard<NonNullable<PayPalPaymentToken["payment_source"]>> =
  ObjectWith({
    paypal: Optional(IsVaultedWallet),
    venmo: Optional(IsVaultedWallet),
    apple_pay: Optional(IsVaultedWallet),
    card: Optional(
      ObjectWith<PayPalVaultedCard>({
        brand: Optional(IsText),
        last_digits: Optional(IsText),
        expiry: Optional(IsText),
      }),
    ),
  });

export const IsPaymentToken = ObjectWith<PayPalPaymentToken>({
  id: IsText,
  customer: Optional(IsCustomerRef),
  payment_source: Optional(IsTokenSource),
});

export const IsPaymentTokens = ObjectWith<PayPalPaymentTokens>({
  total_pages: Optional(IsCount),
  payment_tokens: Optional(ListOf(IsPaymentToken)),
});

export const IsSetupToken = ObjectWith<PayPalSetupToken>({
  id: IsText,
  customer: ObjectWith<{ id: string }>({ id: IsText }),
});

export const IsDispute = ObjectWith<PayPalDispute>({
  dispute_id: IsText,
  create_time: Optional(IsText),
  reason: Optional(IsText),
  dispute_amount: Optional(IsMoney),
  disputed_transactions: Optional(
    ListOf(
      ObjectWith<{ seller_transaction_id?: string }>({
        seller_transaction_id: Optional(IsText),
      }),
    ),
  ),
});

export const IsEvent = ObjectWith<PayPalEvent>({
  id: IsText,
  event_type: IsText,
  create_time: Optional(IsText),
  resource: ObjectWith<PayPalEvent["resource"]>({
    id: Optional(IsText),
    order_id: Optional(IsText),
  }),
});
