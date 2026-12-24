import {
  CustomerNotFoundError,
  PaymentError,
} from "@antelopejs/interface-payment";

import type { PayPalClient } from "./http";
import { AssertCustomerId } from "./ids";

export interface Account {
  client: PayPalClient;
  webhookId: string;
  timeoutMs: number;
  /** The customers deleted through this process; PayPal keeps no such record. */
  deletedCustomers: Set<string>;
}

const accounts = new Map<string, Account>();
const DEFAULT_ACCOUNT = "";
const MAX_REMEMBERED_DELETIONS = 10_000;

export function RegisterAccount(
  name: string | undefined,
  account: Account,
): void {
  accounts.set(name ?? DEFAULT_ACCOUNT, account);
}

export function ClearAccounts(): void {
  accounts.clear();
}

/**
 * Resolves the configured account a call should use.
 *
 * @param provider - Account name from the interface's trailing selector
 * @throws PaymentError if the module was not configured with that account
 */
export function GetAccount(provider?: string): Account {
  const account = accounts.get(provider ?? DEFAULT_ACCOUNT);
  if (!account) {
    throw new PaymentError(
      provider
        ? `No PayPal account configured under "${provider}"`
        : "The PayPal module has no default account configured",
    );
  }
  return account;
}

/** Refuses an identifier PayPal cannot have issued, or one deleted through this process. */
export function AssertCustomer(account: Account, id: string): void {
  AssertCustomerId(id);
  if (account.deletedCustomers.has(id)) {
    throw new CustomerNotFoundError(id, "customer");
  }
}

export function RememberDeletion(account: Account, id: string): void {
  const { deletedCustomers } = account;
  deletedCustomers.add(id);
  if (deletedCustomers.size <= MAX_REMEMBERED_DELETIONS) return;
  const [oldest] = deletedCustomers;
  deletedCustomers.delete(oldest);
}
