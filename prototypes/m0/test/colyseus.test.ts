import assert from "node:assert/strict";
import { test } from "node:test";
import { startColyseusRelay } from "../src/colyseus/relay.ts";
import { fromColyseus, toColyseus } from "../src/colyseus/translate.ts";
import { decode, encode } from "../src/client/colyseus-codec.ts";
import { conformance } from "./conformance.ts";

process.env.NODE_ENV = "production"; // Quiets Colyseus' developer logging.
conformance("colyseus", (options) => startColyseusRelay(options));

test("translation is lossless for envelopes and refuses values JSON cannot carry", () => {
  const frame = { v: 1, op: "error", requestId: "é", code: "NOT_FOUND", retryable: false } as const;
  const [type, payload] = toColyseus(frame);
  assert.deepEqual(decode(encode({ v: 1, op: type, ...payload })), { kind: "frame", frame });
  for (const data of [new Uint8Array(2), new Date(), 1n, NaN, undefined, new Map()]) {
    assert.deepEqual(fromColyseus("send", { event: "x", data }), { ok: false, code: "MALFORMED" });
  }
});
