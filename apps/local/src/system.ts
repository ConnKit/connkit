import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Clock, Ids } from "@connkit/core";
import { CODE_ALPHABET } from "@connkit/protocol";

export function systemClock(): Clock {
  const origin = performance.now();
  const started = Date.now();
  const now = () => Math.round((performance.now() - origin) * 1000) / 1000;
  return {
    now,
    wall: () => started + now(),
    after(ms, fn) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  };
}

export const systemIds: Ids = {
  session: () => randomBytes(12).toString("base64url"),
  clockEpoch: () => randomBytes(6).toString("base64url"),
  ticket: () => randomBytes(32).toString("base64url"),
  resume: () => randomBytes(32).toString("base64url"),
  collection: () => randomBytes(9).toString("base64url"),
  code: () => letters(6),
  recovery: () => letters(16), // About 77 bits, and still short enough to type.
  // The secrets are random and long, so they need no salt or slow hash.
  digest: (secret) => createHash("sha256").update(secret).digest("base64url"),
};

function letters(length: number): string {
  return Array.from({ length }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
}
