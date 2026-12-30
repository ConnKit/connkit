import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { SqliteStore } from "../src/index.ts";
import { migrate, MIGRATIONS } from "../src/schema.ts";

const room = { session: "s1", app: "quiz", code: "ABCDEF", capacity: 9, joined: 1, epoch: 1, generation: 1, deadline: null, recovery: null, retired: [] };
const first = { session: "s1", epoch: 1, generation: 1 };
function file(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "connkit-sqlite-"));
  t.after(() => rmSync(directory, { recursive: true }));
  return { directory, path: join(directory, "rooms.db") };
}

test("a file from the first schema keeps its rooms when it is brought up to date", (t) => {
  const { path } = file(t);
  const old = new DatabaseSync(path);
  migrate(old, MIGRATIONS.slice(0, 1));
  old.exec(`INSERT INTO room VALUES ('s1', 'quiz', 'ABCDEF', 9, 3, 4, 2, 77.5, '#r', '["#a"]');
    INSERT INTO member VALUES ('s1', 'host', '["#h"]', '[]'), ('s1', 'p3', '["#p"]', '["table"]');
    INSERT INTO snapshot VALUES ('s1', 'checkpoint', 7, 2, 1, 5.5, '{"scores":[1]}');`);
  old.close();

  for (const epoch of [5, 6]) { // Migrated once, and then opened as it is.
    const store = new SqliteStore(path);
    const [stored] = store.open();
    assert.deepEqual(stored!.room, { ...room, joined: 3, epoch, generation: 2, deadline: 77.5, recovery: "#r", retired: ["#a"] });
    assert.deepEqual([stored!.members[0], stored!.collections], [{ id: "p3", secrets: ["#p"], groups: ["table"] }, []]);
    assert.deepEqual(store.snapshot("s1", "checkpoint"), { revision: 7, generation: 2, schema: 1, savedAt: 5.5, data: '{"scores":[1]}' });
    store.close();
  }
});

test("a migration that fails leaves the file at the step before it", (t) => {
  const db = new DatabaseSync(file(t).path);
  assert.throws(() => migrate(db, [MIGRATIONS[0]!, "CREATE TABLE extra (x); SELECT nonsense"]));
  assert.deepEqual(db.prepare("PRAGMA user_version").get(), { __proto__: null, user_version: 1 });
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'extra'").get(), undefined);
  migrate(db);
  db.close();
});

test("a file from a later version is refused and left alone", (t) => {
  const { path } = file(t);
  const db = new DatabaseSync(path);
  migrate(db, [...MIGRATIONS, "CREATE TABLE future (x)"]);
  db.close();
  assert.throws(() => new SqliteStore(path), /newer version/);
});

test("a second process cannot open the same file", (t) => {
  const { path } = file(t);
  const store = new SqliteStore(path);
  t.after(() => store.close());
  const source = `import { SqliteStore } from ${JSON.stringify(import.meta.resolve("../src/index.ts"))}; new SqliteStore(${JSON.stringify(path)});`;
  const { status, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", source], { encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /in use by another relay/);
});

test("what was committed is there after the process is killed", (t) => {
  const { path } = file(t);
  const source = `import { SqliteStore } from ${JSON.stringify(import.meta.resolve("../src/index.ts"))};
    const store = new SqliteStore(${JSON.stringify(path)});
    store.create(${JSON.stringify(room)}, []);
    store.write(${JSON.stringify(first)}, (tx) => tx.snapshot("checkpoint", 0, { revision: 1, generation: 1, schema: 1, savedAt: 0, data: "1" }));
    try { store.write(${JSON.stringify(first)}, (tx) => { tx.room({ joined: 50 }); process.kill(process.pid, "SIGKILL"); while (true); }); } catch {}`;
  assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", source]).signal, "SIGKILL");
  const store = new SqliteStore(path);
  t.after(() => store.close());
  assert.deepEqual([store.open()[0]!.room.joined, store.snapshot("s1", "checkpoint")!.revision], [1, 1]);
});

test("the file is private, and nothing of an ended room can be found in it", { skip: process.platform === "win32" }, (t) => {
  const { directory, path } = file(t);
  const store = new SqliteStore(path);
  t.after(() => store.close());
  const holds = () => readdirSync(directory).filter((name) => readFileSync(join(directory, name)).includes("Seekrit"));
  store.create({ ...room, recovery: "#Seekrit" }, [{ id: "host", secrets: ["#Seekrit"], groups: [] }]);
  store.write(first, (tx) => tx.snapshot("checkpoint", 0, { revision: 1, generation: 1, schema: 1, savedAt: 0, data: `"${"Seekrit".repeat(5_000)}"` }));
  assert.notDeepEqual(holds(), []);
  for (const name of readdirSync(directory)) assert.equal(statSync(join(directory, name)).mode & 0o077, 0, name);
  store.remove(first);
  assert.deepEqual(holds(), []);
});
