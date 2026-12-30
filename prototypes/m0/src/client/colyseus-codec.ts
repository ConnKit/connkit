import { Packr, unpack } from "msgpackr";
import type { Frame } from "../shared/protocol.ts";

/**
 * Client half of the translation for anyone without the Colyseus SDK. Covers only what ConnKit uses:
 * the JOIN_ROOM handshake and its acknowledgment, ROOM_DATA and ERROR. No schema state.
 */
const JOIN_ROOM = 10, ERROR = 11, ROOM_DATA = 13;
const packr = new Packr({ useRecords: false });
const utf8 = new TextEncoder();
const text = new TextDecoder();

export type Decoded = { kind: "joined"; token: string } | { kind: "frame"; frame: Frame } | { kind: "error" } | { kind: "other" };

export const JOIN_ACK = Uint8Array.of(JOIN_ROOM);

export function encode({ v, op, ...payload }: { v: number; op: string; [key: string]: unknown }): Uint8Array {
  const type = utf8.encode(op);
  if (type.length > 31) throw new Error("op too long for a fixstr");
  // The envelope version has no Colyseus slot, so a non-default one travels in the payload.
  const body = packr.pack(v === 1 ? payload : { ...payload, v });
  return Uint8Array.of(ROOM_DATA, 0xa0 | type.length, ...type, ...body);
}

export function decode(bytes: Uint8Array): Decoded {
  if (bytes[0] === JOIN_ROOM) return { kind: "joined", token: text.decode(bytes.subarray(2, 2 + bytes[1]!)) };
  if (bytes[0] === ERROR) return { kind: "error" };
  if (bytes[0] !== ROOM_DATA) return { kind: "other" };
  const start = 2 + (bytes[1]! & 0x1f); // Every ConnKit op fits a MessagePack fixstr.
  return { kind: "frame", frame: { v: 1, op: text.decode(bytes.subarray(2, start)), ...unpack(bytes.subarray(start)) } };
}
