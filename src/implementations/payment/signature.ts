import { createVerify } from "node:crypto";
import { crc32 } from "node:zlib";
import {
  type WebhookRequest,
  WebhookVerificationError,
} from "@antelopejs/interface-payment";

import type { Account } from "./accounts";
import { CertificateKey } from "./certificates";

const ALGORITHM = "SHA256withRSA";

function requireHeader(request: WebhookRequest, name: string): string {
  const raw = Object.entries(request.headers).find(
    ([header]) => header.toLowerCase() === name,
  )?.[1];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) {
    throw new WebhookVerificationError(
      `The delivery carried no ${name} header`,
    );
  }
  return value;
}

/**
 * Establishes a delivery as PayPal's, without asking PayPal: the signature must
 * be that of the delivery's ID, its time, this account's webhook ID and the
 * checksum of the raw body, under the certificate PayPal publishes.
 *
 * PayPal repeats a delivery for three days, so its age is not checked;
 * de-duplicating on the event ID is the caller's defence against a replay.
 */
export async function AssertGenuine(
  request: WebhookRequest,
  account: Account,
): Promise<void> {
  if (!account.webhookId) {
    throw new WebhookVerificationError(
      "No webhookId is configured, so no delivery can be verified",
    );
  }
  const signature = requireHeader(request, "paypal-transmission-sig");
  const id = requireHeader(request, "paypal-transmission-id");
  const time = requireHeader(request, "paypal-transmission-time");
  const address = requireHeader(request, "paypal-cert-url");
  if (requireHeader(request, "paypal-auth-algo") !== ALGORITHM) {
    throw new WebhookVerificationError(
      `The delivery is not signed with ${ALGORITHM}`,
    );
  }
  const key = await CertificateKey(address, account.timeoutMs);
  const signed = `${id}|${time}|${account.webhookId}|${crc32(request.body)}`;
  const isGenuine = createVerify("SHA256")
    .update(signed)
    .verify(key, signature, "base64");
  if (!isGenuine) {
    throw new WebhookVerificationError(
      "The signature does not match the delivery",
    );
  }
}
