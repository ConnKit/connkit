import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LIMITS } from "@connkit/core";
import { LIMIT_NAMES, limitHelp, parseLimits, valueOf } from "../src/limits.ts";
import { SERVER_LIMITS } from "../src/server.ts";

const leaves = (value: object, path = ""): string[] =>
  Object.entries(value).flatMap(([key, inner]) => (typeof inner === "object" ? leaves(inner, `${path}${key}.`) : [path + key]));

test("every limit has a name, its default is accepted, and the help lists it", () => {
  assert.deepEqual([...LIMIT_NAMES].sort(), leaves({ ...DEFAULT_LIMITS, ...SERVER_LIMITS }).sort());
  const defaults = parseLimits([]);
  assert.deepEqual(defaults, { limits: DEFAULT_LIMITS, ...SERVER_LIMITS });
  assert.deepEqual(parseLimits(LIMIT_NAMES.map((name) => `${name}=${valueOf(defaults, name)}`)), defaults);
  for (const name of LIMIT_NAMES) assert.match(limitHelp(), new RegExp(`^  ${name} +\\d+(KiB|MiB)? +\\w`, "m"));
});

test("values are read with their units and change nothing else", () => {
  const { limits, queues, sockets } = parseLimits(["hostByteRate.burst=8MiB", "participantByteRate.perSecond=100KiB", "queues.ageMs=5000", "sockets=600", "rooms=5", "rooms=6"]);
  assert.deepEqual([limits.hostByteRate, limits.participantByteRate.perSecond, queues.ageMs, sockets, limits.rooms], [{ perSecond: 2 ** 20, burst: 2 ** 23 }, 102_400, 5_000, 600, 6]);
  assert.equal(DEFAULT_LIMITS.hostByteRate.burst, 2 ** 22);
});

test("a wrong setting is refused with what is allowed", () => {
  for (const [setting, message] of [
    ["rooms", /<name>=<value>/], ["=5", /<name>=<value>/], ["room=5", /no limit called room\./], ["hostRate=5", /no limit called hostRate\./], ["constructor=5", /no limit/],
    ["rooms=", /from 1 to 1000000/], ["rooms=-1", /from 1/], ["rooms=1.5", /whole number/], ["rooms=1e3", /whole number/], ["rooms=5KiB", /whole number from/], ["rooms=1000001", /to 1000000/],
    ["hostGraceMs=20m", /of milliseconds from 1000 to 2147483647/], ["hostByteRate.burst=259KiB", /of bytes, KiB or MiB from 260KiB to 1024MiB/], ["participantByteRate.burst=1KiB", /from 17KiB/],
    ["players.max=50", /players\.default \(100\) may not be above players\.max \(50\)/], ["silenceMs=5000", /heartbeatMs/], ["sockets=2000", /connections \(1024\)/], ["queues.totalBytes=300KiB", /queues\.socketBytes \(512KiB\)/],
  ] as const) assert.throws(() => parseLimits([setting]), message, setting);
  assert.equal(parseLimits(["players.max=50", "players.default=50"]).limits.players.max, 50); // Whatever the order.
});
