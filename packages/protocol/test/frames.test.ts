import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ERRORS, LIMITS, normalizeCode, normalizeCredential, parseClientFrame, parseRefusal, parseServerFrame } from "../src/index.ts";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));

test("client frame fixtures are classified exactly", () => {
  for (const { name, text, result } of load("client-frames.json").cases) {
    const { frame, ...rest } = result;
    assert.deepEqual(parseClientFrame(text), frame ? { ...rest, value: frame } : rest, name);
  }
});

test("refusal fixtures are read exactly, and state the registry's defaults", () => {
  const { cases, retryable } = load("refusals.json");
  for (const { name, text, result } of cases) assert.deepEqual(parseRefusal(text), result ?? undefined, name);
  assert.deepEqual(retryable, Object.fromEntries(Object.entries(ERRORS).map(([code, entry]) => [code, entry.retryable])));
});

test("every relay frame in the room fixture satisfies the client's validator", () => {
  let count = 0;
  for (const { expect } of ["room", "recovery", "adoption", "collections", "joins"].flatMap((name) => load(`${name}.json`).steps)) {
    for (const frame of Object.values(expect).flat()) {
      assert.deepEqual(parseServerFrame(JSON.stringify(frame)), frame);
      count++;
    }
  }
  assert.ok(count > 100);
});

test("event data is measured in UTF-8 bytes of compact JSON", () => {
  const send = (data: unknown, pad = "") => parseClientFrame(`{"v":1,"op":"send","event":"x",${pad}"data":${JSON.stringify(data)}}`);
  assert.equal(send("é".repeat((LIMITS.eventBytes - 2) / 2)).ok, true);
  assert.deepEqual(send("é".repeat((LIMITS.eventBytes - 2) / 2) + "a"), { ok: false, code: "TOO_LARGE" });
  assert.equal(send("a".repeat(LIMITS.eventBytes - 2), " ".repeat(500)).ok, true); // Whitespace does not count.
});

test("nesting as deep as a frame allows does not throw", () => {
  const depth = LIMITS.eventBytes / 2;
  const deep = parseClientFrame(`{"v":1,"op":"send","event":"x","data":${"[".repeat(depth)}${"]".repeat(depth)}}`);
  assert.doesNotThrow(() => JSON.stringify(deep));
});

test("a client ignores unknown relay operations and refuses broken frames", () => {
  assert.equal(parseServerFrame('{"v":1,"op":"groups","seq":4}'), undefined);
  assert.deepEqual(parseServerFrame('{"v":1,"op":"error","code":"NEW_CODE","retryable":true}'),
    { v: 1, op: "error", code: "INTERNAL", retryable: true });
  for (const bad of [
    "{", "[]", '{"v":2,"op":"ack","requestId":"r"}', '{"v":1,"op":"ack"}', '{"v":1,"op":"presence","member":"p1","state":"?"}',
    '{"v":1,"op":"message","from":"p1","event":"x","epoch":1,"receivedAt":1}',
    '{"v":1,"op":"welcome","session":"s","role":"host","id":"host","generation":1,"epoch":1,"clockEpoch":"c","status":"active"}',
    '{"v":1,"op":"welcome","session":"s","role":"host","id":"host","generation":1,"epoch":1,"clockEpoch":"c","status":"active","at":1,"resume":"r","roster":["p1"]}',
    '{"v":1,"op":"welcome","session":"s","role":"participant","id":"p1","generation":1,"epoch":1,"clockEpoch":"c","status":"active","at":1}',
    '{"v":1,"op":"message","from":"p1","event":"x","data":1,"epoch":1,"receivedAt":1,"seq":1}',
    '{"v":1,"op":"hostStatus","status":"pending"}', '{"v":1,"op":"marked","requestId":"r","clockEpoch":"c","deadline":1,"epoch":1}',
    '{"v":1,"op":"timing","requestId":"r","members":[{"member":"p1"}]}', '{"v":1,"op":"hostStatus","status":"restoring"}',
    '{"v":1,"op":"welcome","session":"s","role":"host","id":"host","generation":1,"epoch":1,"clockEpoch":"c","status":"active","at":1,"resume":"r","roster":[]}',
    '{"v":1,"op":"welcome","session":"s","role":"participant","id":"p1","generation":1,"epoch":1,"clockEpoch":"c","status":"active","at":1,"resume":"r","checkpoint":{"revision":1,"generation":1,"schema":1,"savedAt":1}}',
    '{"v":1,"op":"snapshot","requestId":"r"}', '{"v":1,"op":"state","revision":1}', '{"v":1,"op":"collection","requestId":"r"}',
    '{"v":1,"op":"collection.opened","collection":{"id":"c","prompt":1,"closesAt":1,"submitted":[],"kind":"choice"}}',
    '{"v":1,"op":"page","requestId":"r","items":[{"id":"x"}],"next":"c.1","highWater":"c.1","hasMore":false}',
  ]) assert.throws(() => parseServerFrame(bad), bad);
});

test("codes are normalized and bounded", () => {
  assert.equal(normalizeCode("  ab2c9d\n"), "AB2C9D");
  for (const bad of ["", "abc", "a b2c9", "ÀB2C9D", "x".repeat(17)]) assert.equal(normalizeCode(bad), undefined);
});

test("recovery codes forgive how they were typed", () => {
  assert.equal(normalizeCredential(" abcd-2345 efgh\n"), "ABCD2345EFGH");
  for (const bad of ["", "short", "ABCD_EFGH", "x".repeat(65)]) assert.equal(normalizeCredential(bad), undefined);
});

test("the error registry has text for every code", () => {
  for (const { message } of Object.values(ERRORS)) assert.match(message, /\.$/);
});

test("an answer with the longest IDs that a member may use can be read", () => {
  const id = `${"p".repeat(LIMITS.idChars)}/${"x".repeat(LIMITS.idChars)}`;
  const page = (item: string) => JSON.stringify({ v: 1, op: "page", requestId: "r", items: [{ id: item, member: "p1", data: 1, at: 0 }], next: "c.1", highWater: "c.1", hasMore: false });
  assert.equal(parseServerFrame(page(id))?.op, "page");
  assert.throws(() => parseServerFrame(page(`${id}x`)));
});
