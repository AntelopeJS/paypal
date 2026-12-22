import { PaymentError } from "@antelopejs/interface-payment";

import {
  IsFlag,
  IsText,
  ObjectWith,
  Optional,
  ParseAs,
  RecordOf,
} from "./guards";

/**
 * What this module keeps on an order, in the purchase unit's `custom_id`: the
 * one field of an order that PayPal gives back, that a later call can change
 * and that the payer never sees.
 */
export interface OrderRecord {
  metadata?: Record<string, string>;
  customer?: string;
  method?: string;
  offSession?: boolean;
  /** PayPal's issue code for the refusal. */
  refusal?: string;
  canceled?: boolean;
}

export interface RefundRecord {
  metadata?: Record<string, string>;
  reason?: string;
}

interface StoredOrderRecord {
  antelope: string;
  m?: Record<string, string>;
  c?: string;
  p?: string;
  o?: boolean;
  f?: string;
  x?: boolean;
}

interface StoredRefundRecord {
  m?: Record<string, string>;
  r?: string;
}

const VERSION = "1";
const ORDER_LIMIT = 255;
const REFUND_LIMIT = 127;
const CLOSING_ROOM = 48;

const IsTexts = RecordOf(IsText);

const IsStoredOrder = ObjectWith<StoredOrderRecord>({
  antelope: IsText,
  m: Optional(IsTexts),
  c: Optional(IsText),
  p: Optional(IsText),
  o: Optional(IsFlag),
  f: Optional(IsText),
  x: Optional(IsFlag),
});

const IsStoredRefund = ObjectWith<StoredRefundRecord>({
  m: Optional(IsTexts),
  r: Optional(IsText),
});

function hasEntries(metadata: Record<string, string> | undefined): boolean {
  return Object.keys(metadata ?? {}).length > 0;
}

function assertFits(text: string, limit: number, what: string): void {
  if (text.length <= limit) return;
  throw new PaymentError(
    `PayPal keeps ${limit} characters of ${what} metadata as this module encodes it, and this one takes ${text.length}`,
    "INVALID_STRING_LENGTH",
  );
}

export function WriteOrderRecord(record: OrderRecord): string {
  const stored: StoredOrderRecord = {
    antelope: VERSION,
    m: hasEntries(record.metadata) ? record.metadata : undefined,
    c: record.customer,
    p: record.method,
    o: record.offSession,
    f: record.refusal,
    x: record.canceled,
  };
  const text = JSON.stringify(stored);
  const isClosed = record.refusal || record.canceled;
  assertFits(
    text,
    isClosed ? ORDER_LIMIT : ORDER_LIMIT - CLOSING_ROOM,
    "order",
  );
  return text;
}

/** Reads the record of an order, or nothing for an order this module did not create. */
export function ReadOrderRecord(
  customId: string | undefined,
): OrderRecord | undefined {
  const stored = ParseAs(customId ?? "", IsStoredOrder);
  return (
    stored && {
      metadata: stored.m,
      customer: stored.c,
      method: stored.p,
      offSession: stored.o,
      refusal: stored.f,
      canceled: stored.x,
    }
  );
}

/**
 * A refund's `custom_id` holds 127 characters, and PayPal documents the one it
 * gives back as letters, digits and `-_.,` only, so the record is base64url.
 */
export function WriteRefundRecord(record: RefundRecord): string | undefined {
  if (!hasEntries(record.metadata) && !record.reason) return undefined;
  const stored: StoredRefundRecord = {
    m: hasEntries(record.metadata) ? record.metadata : undefined,
    r: record.reason,
  };
  const text = Buffer.from(JSON.stringify(stored)).toString("base64url");
  assertFits(text, REFUND_LIMIT, "refund");
  return text;
}

export function ReadRefundRecord(customId: string | undefined): RefundRecord {
  const text = Buffer.from(customId ?? "", "base64url").toString("utf8");
  const stored = ParseAs(text, IsStoredRefund);
  return { metadata: stored?.m, reason: stored?.r };
}
