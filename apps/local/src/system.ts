import { randomBytes, randomInt } from "node:crypto";
import type { Clock, Ids } from "@connkit/core";
import { CODE_ALPHABET } from "@connkit/protocol";

export function systemClock(): Clock {
  const origin = performance.now();
  return {
    now: () => Math.round((performance.now() - origin) * 1000) / 1000,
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
  code: () => Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join(""),
};
