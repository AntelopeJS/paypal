import { type KeyObject, X509Certificate } from "node:crypto";
import {
  IsPaymentError,
  PaymentError,
  WebhookVerificationError,
} from "@antelopejs/interface-payment";

const PAYPAL_DOMAIN = ".paypal.com";
const CERTIFICATE_PATH = /^\/v1\/notifications\/certs\/[A-Za-z0-9_-]+$/;
const MAX_CACHED = 16;
const NOT_FOUND = 404;

const keys = new Map<string, Promise<KeyObject>>();

/**
 * Accepts only the address of a certificate on a PayPal host. The URL comes from
 * the delivery itself, so without this rule a forger would name a certificate of
 * their own, or have the server call any address they like.
 */
function assertPayPalUrl(text: string): string {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  const isPayPal =
    url?.protocol === "https:" &&
    url.hostname.endsWith(PAYPAL_DOMAIN) &&
    `${url.port}${url.username}${url.password}${url.search}${url.hash}` ===
      "" &&
    CERTIFICATE_PATH.test(url.pathname);
  if (!url || !isPayPal) {
    throw new WebhookVerificationError(
      "The delivery names a certificate that is not at a PayPal address",
    );
  }
  return url.href;
}

async function download(url: string, timeoutMs: number): Promise<KeyObject> {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (response.status === NOT_FOUND) {
    throw new WebhookVerificationError(
      "PayPal has no certificate at the address the delivery names",
    );
  }
  if (!response.ok) throw new Error(`PayPal answered ${response.status}`);
  return new X509Certificate(text).publicKey;
}

/**
 * The public key PayPal signed a delivery with, downloaded once per address and
 * kept, the sixteen most recent at most.
 *
 * @throws WebhookVerificationError if the address is not PayPal's
 * @throws PaymentError if the certificate could not be read, so the delivery is
 *   refused as an outage and PayPal sends it again
 */
export async function CertificateKey(
  address: string,
  timeoutMs: number,
): Promise<KeyObject> {
  const url = assertPayPalUrl(address);
  const key = keys.get(url) ?? download(url, timeoutMs);
  keys.delete(url);
  keys.set(url, key);
  const [oldest] = keys.keys();
  if (keys.size > MAX_CACHED) keys.delete(oldest);
  try {
    return await key;
  } catch (cause) {
    keys.delete(url);
    if (IsPaymentError(cause)) throw cause;
    throw new PaymentError(
      `PayPal's signing certificate could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
      "unreachable",
    );
  }
}
