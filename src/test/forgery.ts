import { crc32 } from "node:zlib";
import type { WebhookRequest } from "@antelopejs/interface-payment";

import type { JsonObject } from "./standin/json";

const CHECKSUM_BITS = 32;
const SPACE = " ";
const TAB = 0x09;

interface Change {
  checksumDelta: number;
  tabs: number;
}

function eliminate(wanted: Change, known: Map<number, Change>): Change {
  let { checksumDelta, tabs } = wanted;
  for (let bit = CHECKSUM_BITS - 1; bit >= 0; bit -= 1) {
    const change = known.get(bit);
    if (change && (checksumDelta >>> bit) & 1) {
      checksumDelta ^= change.checksumDelta;
      tabs ^= change.tabs;
    }
  }
  return { checksumDelta, tabs };
}

function withTabs(body: Buffer, start: number, tabs: number): Buffer {
  const changed = Buffer.from(body);
  for (let index = 0; index < CHECKSUM_BITS; index += 1) {
    if ((tabs >>> index) & 1) changed[start + index] = TAB;
  }
  return changed;
}

function padToChecksum(event: JsonObject, checksum: number): Buffer {
  const text = Buffer.from(JSON.stringify(event));
  const body = Buffer.concat([text, Buffer.alloc(CHECKSUM_BITS, SPACE)]);
  const plain = crc32(body);
  const known = new Map<number, Change>();
  for (let index = 0; index < CHECKSUM_BITS; index += 1) {
    const tabs = 1 << index;
    const checksumDelta = crc32(withTabs(body, text.length, tabs)) ^ plain;
    const change = eliminate({ checksumDelta, tabs }, known);
    known.set(CHECKSUM_BITS - 1 - Math.clz32(change.checksumDelta), change);
  }
  const { tabs } = eliminate(
    { checksumDelta: plain ^ checksum, tabs: 0 },
    known,
  );
  return withTabs(body, text.length, tabs);
}

export function Forge(
  delivery: WebhookRequest,
  event: JsonObject,
): WebhookRequest {
  const checksum = crc32(delivery.body);
  const body = padToChecksum(event, checksum);
  if (crc32(body) !== checksum) throw new Error("The forgery does not verify");
  return { ...delivery, body };
}
