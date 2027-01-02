import { DEFAULT_LIMITS, type Limits } from "@connkit/core";
import { LIMITS } from "@connkit/protocol";
import type { QueueLimits } from "@connkit/transport";
import { SERVER_LIMITS } from "./server.ts";

/** What `startServer` takes. */
export type Chosen = { limits: Limits; queues: QueueLimits; connections: number; sockets: number };
type Entry = [meaning: string, min: number, max: number, unit?: "bytes"];

const COUNT = 1_000_000;
/** The longest that a timer can wait, about 24 days. */
const MS = 2 ** 31 - 1;
const KIB = 1024;
const GIB = 2 ** 30;

/** Every limit of the relay, by its path in `Chosen` without the leading `limits`. */
const ENTRIES: Record<string, Entry> = {
  rooms: ["Rooms on this relay", 1, COUNT],
  "players.default": ["Participants in a room, if its host does not say", 1, COUNT],
  "players.max": ["Most that a host may ask for", 1, COUNT],
  connections: ["TCP connections of any kind", 1, COUNT],
  sockets: ["WebSockets among them", 1, COUNT],
  strangers: ["WebSockets that have not said who they are", 1, COUNT],
  helloMs: ["Time they have for that", 1_000, MS],
  ticketMs: ["Life of an unused ticket", 1_000, MS],
  heartbeatMs: ["Time between checks of a connection", 1_000, MS],
  silenceMs: ["Silence after which it is dropped", 2_000, MS],
  participantGraceMs: ["How long a seat waits for its participant", 1_000, MS],
  hostGraceMs: ["How long a room waits for its host", 1_000, MS],
  restoreMs: ["Time a returning host has to get ready", 1_000, MS],
  transferMs: ["Life of a transfer code", 1_000, MS],
  // The SDK sends eight pings as soon as it is connected.
  "participantRate.perSecond": ["Messages one participant may send", 1, COUNT],
  "participantRate.burst": ["The same at once", 10, COUNT],
  // A burst has to hold the largest frame, and a rate has to get it through before clients give up on the connection.
  "participantByteRate.perSecond": ["Bytes one participant may send", 8 * KIB, GIB, "bytes"],
  "participantByteRate.burst": ["The same at once", LIMITS.frameBytes, GIB, "bytes"],
  "hostRate.perSecond": ["Messages one host may send", 1, COUNT],
  "hostRate.burst": ["The same at once", 10, COUNT],
  "hostByteRate.perSecond": ["Bytes one host may send", 64 * KIB, GIB, "bytes"],
  "hostByteRate.burst": ["The same at once", LIMITS.hostFrameBytes, GIB, "bytes"],
  "egressRate.perSecond": ["Bytes delivered in a room for its host, for each recipient", 64 * KIB, GIB, "bytes"],
  "egressRate.burst": ["The same at once", 64 * KIB, GIB, "bytes"],
  "collections.open": ["Open polls and boxes in a room", 1, COUNT],
  "collections.total": ["Polls and boxes in the life of a room", 1, COUNT],
  "collections.bytes": ["Stored answers of a room", 4 * KIB, GIB, "bytes"],
  "collections.retentionMs": ["How long results stay after closing", 1_000, MS],
  "collections.pageBytes": ["Answers in one page", 4 * KIB, GIB, "bytes"],
  holdMs: ["How long an answer may wait to be stored", 1_000, MS],
  // The largest answer holds a checkpoint.
  "queues.socketBytes": ["Undelivered bytes for one device", LIMITS.hostFrameBytes, GIB, "bytes"],
  "queues.ageMs": ["How long they may wait", 500, MS],
  "queues.totalBytes": ["Undelivered bytes for all devices", LIMITS.hostFrameBytes, 64 * GIB, "bytes"],
};

/** Pairs of which the first may not exceed the second. */
const ORDER = [["players.default", "players.max"], ["heartbeatMs", "silenceMs"], ["sockets", "connections"], ["queues.socketBytes", "queues.totalBytes"]] as const;

/** A copy of the defaults. */
function defaults(): Chosen {
  const { connections, sockets, queues } = SERVER_LIMITS;
  return structuredClone({ limits: DEFAULT_LIMITS, queues, connections, sockets });
}

/** The object that has the limit, and its name there. */
function slot(chosen: Chosen, name: string): [Record<string, number>, string] {
  const path = name.split(".");
  const last = path.pop()!;
  const root = path[0] === "queues" || name in chosen ? chosen : chosen.limits;
  return [path.reduce((at, key) => (at as unknown as Record<string, object>)[key]!, root as object) as Record<string, number>, last];
}

export function valueOf(chosen: Chosen, name: string): number {
  const [at, key] = slot(chosen, name);
  return at[key]!;
}

const sizes = [["MiB", KIB * KIB], ["KiB", KIB]] as const;
function show(value: number, unit: Entry[3]): string {
  const [suffix, size] = (unit && sizes.find(([, size]) => value % size === 0)) || ["", 1];
  return `${value / size}${suffix}`;
}

/** The defaults with what each `<name>=<value>` changes. Throws an error that says what is allowed. */
export function parseLimits(settings: readonly string[]): Chosen {
  const chosen = defaults();
  for (const setting of settings) {
    const [, name, value] = /^([^=]+)=(.*)$/.exec(setting) ?? [];
    if (name === undefined) throw new Error(`--limit takes <name>=<value>, not: ${setting}`);
    if (!Object.hasOwn(ENTRIES, name)) throw new Error(`There is no limit called ${name}. The help lists their names.`);
    const [, min, max, unit] = ENTRIES[name]!;
    const [, digits, suffix] = /^(\d+)(KiB|MiB)?$/.exec(value!) ?? [];
    const number = Number(digits) * (sizes.find(([known]) => known === suffix)?.[1] ?? 1);
    if (digits === undefined || (suffix && !unit) || number < min || number > max) {
      throw new Error(`--limit ${setting}: expected a whole number${unit ? " of bytes, KiB or MiB" : name.endsWith("Ms") ? " of milliseconds" : ""} from ${show(min, unit)} to ${show(max, unit)}`);
    }
    const [at, key] = slot(chosen, name);
    at[key] = number;
  }
  for (const [less, more] of ORDER) {
    const [low, high] = [less, more].map((name) => show(valueOf(chosen, name), ENTRIES[name]![3]));
    if (valueOf(chosen, less) > valueOf(chosen, more)) throw new Error(`The limit ${less} (${low}) may not be above ${more} (${high}). Change both with --limit.`);
  }
  return chosen;
}

/** One line for each limit: its name, default and meaning. */
export function limitHelp(): string {
  const chosen = defaults();
  return Object.entries(ENTRIES).map(([name, [meaning, , , unit]]) => `  ${name.padEnd(31)}${show(valueOf(chosen, name), unit).padEnd(9)}${meaning}\n`).join("");
}
export const LIMIT_NAMES: readonly string[] = Object.keys(ENTRIES);
