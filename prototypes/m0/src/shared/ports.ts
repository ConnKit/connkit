import { randomBytes } from "node:crypto";

/** Monotonic relay time plus timers, injectable so tests never wait on the wall clock. */
export interface Clock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
}

export type IdKind = "session" | "code" | "member" | "ticket" | "resume" | "clock";
export interface Ids {
  next(kind: IdKind): string;
}

export function systemClock(): Clock {
  const origin = performance.now();
  return {
    now: () => Math.round((performance.now() - origin) * 1000) / 1000,
    after(ms, fn) {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
  };
}

// No 0/O, 1/I/L, U/V confusion.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTWXYZ";

export function systemIds(): Ids {
  let member = 0;
  return {
    next(kind) {
      if (kind === "member") return `p${++member}`;
      if (kind === "code") {
        let code = "";
        while (code.length < 6) {
          const byte = randomBytes(1)[0]!;
          if (byte < 232) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
        }
        return code;
      }
      const bytes = kind === "ticket" || kind === "resume" ? 32 : 12;
      return randomBytes(bytes).toString("base64url");
    },
  };
}
