import { checkFrame, type Checked, type ClientFrame, type Frame } from "../shared/protocol.ts";

/**
 * Server half of the translation. A ConnKit op becomes a Colyseus message type and the rest of the
 * envelope becomes its MessagePack payload. `hello` has no equivalent: Colyseus authenticates from the URL.
 */
export function toColyseus({ v: _v, op, ...payload }: Frame): [type: string, payload: object] {
  return [op, payload];
}

export function fromColyseus(type: string | number, payload: unknown): Checked<ClientFrame> {
  if (typeof type !== "string" || typeof payload !== "object" || payload === null || !isJson(payload)) {
    return { ok: false, code: "MALFORMED" };
  }
  return checkFrame({ v: 1, ...payload, op: type });
}

/** MessagePack also decodes binary, dates, maps, bigint and NaN, none of which exist in the v1 contract. */
function isJson(x: unknown): boolean {
  if (x === null || typeof x === "string" || typeof x === "boolean") return true;
  if (typeof x === "number") return Number.isFinite(x);
  if (Array.isArray(x)) return x.every(isJson);
  return typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype && Object.values(x).every(isJson);
}
