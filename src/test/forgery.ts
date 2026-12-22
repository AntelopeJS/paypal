import { crc32 } from "node:zlib";
import type { WebhookRequest } from "@antelopejs/interface-payment";

import type { JsonObject } from "./standin/json";

const CHECKSUM_BITS = 32;
const SPACE = " ";
const TAB = 0x09;

/** Which of the trailing spaces become tabs, and what that does to the checksum. */
interface Change {
  effect: number;
  tabs: number;
}

/** Cancels the bits of `wanted` that `known` can, highest first. */
function reduce(wanted: Change, known: Map<number, Change>): Change {
  let { effect, tabs } = wanted;
  for (let bit = CHECKSUM_BITS - 1; bit >= 0; bit -= 1) {
    const change = known.get(bit);
    if (change && (effect >>> bit) & 1) {
      effect ^= change.effect;
      tabs ^= change.tabs;
    }
  }
  return { effect, tabs };
}

function withTabs(body: Buffer, start: number, tabs: number): Buffer {
  const changed = Buffer.from(body);
  for (let index = 0; index < CHECKSUM_BITS; index += 1) {
    if ((tabs >>> index) & 1) changed[start + index] = TAB;
  }
  return changed;
}

/**
 * Writes `event` with the CRC32 of another body. JSON ignores the 32 spaces or
 * tabs added after it, and each choice moves the checksum by a fixed amount, so
 * the right ones are found by elimination.
 */
function writeWithChecksum(event: JsonObject, checksum: number): Buffer {
  const text = Buffer.from(JSON.stringify(event));
  const body = Buffer.concat([text, Buffer.alloc(CHECKSUM_BITS, SPACE)]);
  const plain = crc32(body);
  const known = new Map<number, Change>();
  for (let index = 0; index < CHECKSUM_BITS; index += 1) {
    const tabs = 1 << index;
    const effect = crc32(withTabs(body, text.length, tabs)) ^ plain;
    const change = reduce({ effect, tabs }, known);
    known.set(CHECKSUM_BITS - 1 - Math.clz32(change.effect), change);
  }
  const { tabs } = reduce({ effect: plain ^ checksum, tabs: 0 }, known);
  return withTabs(body, text.length, tabs);
}

/** Replaces the event of a genuine delivery and keeps its signed headers valid. */
export function Forge(
  delivery: WebhookRequest,
  event: JsonObject,
): WebhookRequest {
  const checksum = crc32(delivery.body);
  const body = writeWithChecksum(event, checksum);
  if (crc32(body) !== checksum) throw new Error("The forgery does not verify");
  return { ...delivery, body };
}
