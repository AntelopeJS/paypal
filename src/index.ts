import { ImplementInterface } from "@antelopejs/interface-core";
import * as payment from "@antelopejs/interface-payment";

import { type Config, ToAccount } from "./config";
import {
  ClearAccounts,
  RegisterAccount,
} from "./implementations/payment/accounts";

export type { AccountConfig, Config, PayPalEnvironment } from "./config";

export async function construct(config: Config): Promise<void> {
  RegisterAccount(undefined, ToAccount(config, config));
  for (const [name, account] of Object.entries(config.accounts ?? {})) {
    RegisterAccount(name, ToAccount(account, config));
  }
  ImplementInterface(payment, await import("./implementations/payment"));
}

export function destroy(): void {
  ClearAccounts();
}
