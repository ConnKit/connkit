import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JournalStore, MemoryStore } from "@connkit/core";
import { FakeDatabase, FakeClock } from "@connkit/core/testing";
import { SqliteStore } from "@connkit/store-sqlite";
import { storeContract } from "./store-contract.ts";

storeContract("memory", () => {
  const store = new MemoryStore();
  return { store, reopen: async () => store };
});

storeContract("sqlite", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "connkit-store-"));
  const store = new SqliteStore(join(directory, "rooms.db"));
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true });
  });
  return { store, reopen: async () => store };
});

storeContract("journal", () => {
  const clock = new FakeClock();
  const database = new FakeDatabase();
  const store = () => new JournalStore({ clock, loaded: database.load(), backend: database.backend(clock) });
  return {
    store: store(),
    flush: () => clock.advance(1_000),
    reopen: async () => {
      clock.advance(1_000);
      return store();
    },
  };
});
