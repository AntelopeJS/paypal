import {
  type KeyObject,
  createSign,
  generateKeyPairSync,
  randomUUID,
} from "node:crypto";
import { crc32 } from "node:zlib";
import type { WebhookRequest } from "@antelopejs/interface-payment";

const MODULUS_LENGTH = 2048;
const DAY_MS = 24 * 60 * 60 * 1000;
const SEQUENCE = 0x30;
const SET = 0x31;
const INTEGER = 0x02;
const BIT_STRING = 0x03;
const UTF8_STRING = 0x0c;
const UTC_TIME = 0x17;
const SHORT_LENGTH = 0x80;
const COMMON_NAME = Buffer.from("0603550403", "hex");
const SHA256_WITH_RSA = Buffer.from("06092a864886f70d01010b0500", "hex");
const LINE = /.{1,64}/g;

const CERTIFICATES = "https://api.sandbox.paypal.com/v1/notifications/certs/";

function der(tag: number, ...parts: Buffer[]): Buffer {
  const content = Buffer.concat(parts);
  if (content.length < SHORT_LENGTH) {
    return Buffer.concat([Buffer.from([tag, content.length]), content]);
  }
  const hex = content.length.toString(16);
  const size = Buffer.from(
    hex.padStart(hex.length + (hex.length % 2), "0"),
    "hex",
  );
  const head = Buffer.from([tag, SHORT_LENGTH + size.length]);
  return Buffer.concat([head, size, content]);
}

function utcTime(ms: number): Buffer {
  const digits = new Date(ms).toISOString().replace(/[-:T]/g, "").slice(2, 14);
  return der(UTC_TIME, Buffer.from(`${digits}Z`));
}

/** A self-signed X.509 certificate, which Node can read but not write. */
function selfSigned(publicKey: KeyObject, privateKey: KeyObject): string {
  const algorithm = der(SEQUENCE, SHA256_WITH_RSA);
  const commonName = der(UTF8_STRING, Buffer.from("PayPal stand-in"));
  const name = der(SEQUENCE, der(SET, der(SEQUENCE, COMMON_NAME, commonName)));
  const validity = der(
    SEQUENCE,
    utcTime(Date.now() - DAY_MS),
    utcTime(Date.now() + DAY_MS),
  );
  const body = der(
    SEQUENCE,
    der(INTEGER, Buffer.from([1])),
    algorithm,
    name,
    validity,
    name,
    publicKey.export({ type: "spki", format: "der" }),
  );
  const signature = createSign("SHA256").update(body).sign(privateKey);
  const bits = der(BIT_STRING, Buffer.from([0]), signature);
  const lines = der(SEQUENCE, body, algorithm, bits)
    .toString("base64")
    .match(LINE);
  return [
    "-----BEGIN CERTIFICATE-----",
    ...(lines ?? []),
    "-----END CERTIFICATE-----",
    "",
  ].join("\n");
}

/** Signs deliveries as PayPal documents it, with a key of the stand-in's own. */
export class WebhookSigner {
  readonly certificateUrl = `${CERTIFICATES}CERT-stand-in`;
  /** How often the certificate has been asked for. */
  downloads = 0;
  /** Set while PayPal fails to serve its certificate. */
  isFailing = false;
  readonly certificate: string;
  private readonly privateKey: KeyObject;

  constructor() {
    const pair = generateKeyPairSync("rsa", { modulusLength: MODULUS_LENGTH });
    this.privateKey = pair.privateKey;
    this.certificate = selfSigned(pair.publicKey, pair.privateKey);
  }

  sign(text: string, webhookId: string, sentAt: string): WebhookRequest {
    const body = Buffer.from(text);
    const id = randomUUID();
    const signature = createSign("SHA256")
      .update(`${id}|${sentAt}|${webhookId}|${crc32(body)}`)
      .sign(this.privateKey, "base64");
    return {
      body,
      headers: {
        "content-type": "application/json",
        "paypal-auth-algo": "SHA256withRSA",
        "paypal-cert-url": this.certificateUrl,
        "paypal-transmission-id": id,
        "paypal-transmission-sig": signature,
        "paypal-transmission-time": sentAt,
      },
    };
  }
}

/**
 * Answers requests for a certificate in PayPal's place. The module accepts only
 * a PayPal address, so the address stays PayPal's and only the network is
 * replaced; every other request goes out as it is.
 */
export function ServeCertificate(signer: WebhookSigner): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(CERTIFICATES)) return original(input, init);
    signer.downloads += 1;
    if (signer.isFailing) return new Response("", { status: 503 });
    return url === signer.certificateUrl
      ? new Response(signer.certificate)
      : new Response("", { status: 404 });
  };
  return () => {
    globalThis.fetch = original;
  };
}
