import { chmodSync, closeSync, openSync } from "node:fs";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import {
  Fenced, type Authority, type MemberRecord, type ResponseRecord, type RoomRecord, type SnapshotRecord, type Store, type StoredRoom, type Transaction,
} from "@connkit/core";
import type { SnapshotKind } from "@connkit/protocol";
import { migrate } from "./schema.ts";

type Row = Record<string, any>;
const ROOM_COLUMNS = { joined: "joined", generation: "generation", deadline: "deadline", recovery: "recovery", retired: "retired" } as const;

/**
 * Keeps rooms in one file. A call returns after SQLite has had the operating system flush the commit to the drive, so
 * what was acknowledged survives a crash of the process, the system, or, with a drive that is honest about it, the power.
 */
export class SqliteStore implements Store {
  readonly durability = "disk";
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();

  /** Creates the file if needed, for this user only. Throws if another process has it open. */
  constructor(path: string) {
    closeSync(openSync(path, "a", 0o600));
    chmodSync(path, 0o600); // It holds what players sent. The side files take over these permissions.
    this.#db = new DatabaseSync(path);
    try {
      // Exclusive, because two relays on one file would both believe that they own its rooms.
      this.#db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON");
      this.#db.exec("BEGIN EXCLUSIVE; COMMIT"); // Takes the lock now.
      migrate(this.#db);
    } catch (error) {
      this.#db.close();
      if ((error as { errcode?: number }).errcode === 5) throw new Error(`${path} is in use by another relay`, { cause: error });
      throw error;
    }
  }

  open(sessions?: readonly string[]): StoredRoom[] {
    const [named, values] = sessions ? [" WHERE session IN (SELECT value FROM json_each(?))", [JSON.stringify(sessions)]] : ["", []];
    this.#run(`UPDATE room SET epoch = epoch + 1${named}`, ...values);
    return this.#all(`SELECT * FROM room${named}`, ...values).map((row) => ({
      room: {
        session: row.session, app: row.app, code: row.code, capacity: row.capacity, joined: row.joined, epoch: row.epoch,
        generation: row.generation, deadline: row.deadline, recovery: row.recovery, retired: JSON.parse(row.retired),
      },
      // In joining order, like a room that was never restarted.
      members: this.#all("SELECT * FROM member WHERE session = ? ORDER BY length(id), id", row.session)
        .map(({ id, secrets, groups }) => ({ id, secrets: JSON.parse(secrets), groups: JSON.parse(groups) })),
      collections: this.#all("SELECT * FROM collection WHERE session = ? ORDER BY rowid", row.session).map((entry) => ({
        ...JSON.parse(entry.definition), id: entry.id, key: entry.key, status: entry.status, closesAt: entry.closes_at,
        expiresAt: entry.expires_at, revision: entry.revision, total: entry.total, bytes: entry.bytes, counts: JSON.parse(entry.counts),
      })),
    }));
  }

  create(room: RoomRecord, members: readonly MemberRecord[]): void {
    this.#transact(() => {
      const { session, app, code, capacity, joined, epoch, generation, deadline, recovery, retired } = room;
      this.#run("INSERT INTO room (session, app, code, capacity, joined, epoch, generation, deadline, recovery, retired) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        session, app, code, capacity, joined, epoch, generation, deadline, recovery, JSON.stringify(retired));
      for (const member of members) this.#putMember(session, member);
    });
  }

  write<T>(authority: Authority, change: (tx: Transaction) => T): T {
    const { session, epoch, generation } = authority;
    return this.#transact(() => {
      if (!this.#get("SELECT 1 FROM room WHERE session = ? AND epoch = ? AND generation = ?", session, epoch, generation)) throw new Fenced(session);
      return change({
        room: (changes) => {
          for (const [field, value] of Object.entries(changes)) {
            const stored = field === "retired" ? JSON.stringify(value) : (value as SQLInputValue);
            this.#run(`UPDATE room SET ${ROOM_COLUMNS[field as keyof typeof changes]} = ? WHERE session = ?`, stored, session);
          }
        },
        member: (record) => this.#putMember(session, record),
        removeMember: (id) => this.#run("DELETE FROM member WHERE session = ? AND id = ?", session, id),
        snapshot: (kind, expected, { revision, generation, schema, savedAt, data }) => {
          const stored = this.#get("SELECT revision FROM snapshot WHERE session = ? AND kind = ?", session, kind)?.revision ?? 0;
          if (stored !== expected) return false;
          this.#run("INSERT OR REPLACE INTO snapshot (session, kind, revision, generation, schema, saved_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
            session, kind, revision, generation, schema, savedAt, data);
          return true;
        },
        // Not REPLACE, which would delete the row first, and its responses with it.
        collection: ({ id, key, target, prompt, kind, status, closesAt, expiresAt, revision, total, bytes, counts }) => this.#run(
          `INSERT INTO collection (session, id, key, definition, status, closes_at, expires_at, revision, total, bytes, counts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (session, id) DO UPDATE SET definition = excluded.definition, status = excluded.status, closes_at = excluded.closes_at,
             expires_at = excluded.expires_at, revision = excluded.revision, total = excluded.total, bytes = excluded.bytes, counts = excluded.counts`,
          session, id, key, JSON.stringify({ target, prompt, kind }), status, closesAt, expiresAt, revision, total, bytes, JSON.stringify(counts)),
        respond: (collection, { seq, member, submission, data, at }) => this.#run(
          "INSERT INTO response (session, collection, seq, member, submission, data, at) VALUES (?, ?, ?, ?, ?, ?, ?)", session, collection, seq, member, submission, data, at),
        removeResponses: (collection) => this.#run("DELETE FROM response WHERE session = ? AND collection = ?", session, collection),
      });
    });
  }

  remove({ session, epoch, generation }: Authority): void {
    this.#transact(() => {
      this.#run("DELETE FROM room WHERE session = ? AND epoch = ? AND generation = ?", session, epoch, generation);
      if (this.#get("SELECT 1 FROM room WHERE session = ?", session)) throw new Fenced(session);
    });
    // The write-ahead log still holds what was just deleted.
    this.#db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  snapshot(session: string, kind: SnapshotKind): SnapshotRecord | undefined {
    const row = this.#get("SELECT * FROM snapshot WHERE session = ? AND kind = ?", session, kind);
    return row && { revision: row.revision, generation: row.generation, schema: row.schema, savedAt: row.saved_at, data: row.data };
  }

  response(session: string, collection: string, member: string, submission: string): ResponseRecord | undefined {
    const row = this.#get("SELECT * FROM response WHERE session = ? AND collection = ? AND member = ? AND submission = ?", session, collection, member, submission);
    return row && responseOf(row);
  }

  submitted(session: string, collection: string, member: string): ResponseRecord[] {
    return this.#all("SELECT * FROM response WHERE session = ? AND collection = ? AND member = ? ORDER BY seq", session, collection, member).map(responseOf);
  }

  responses(session: string, collection: string, after: number, until: number, limit: number): ResponseRecord[] {
    return this.#all("SELECT * FROM response WHERE session = ? AND collection = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?", session, collection, after, until, limit).map(responseOf);
  }

  /** Every call returns after its commit. */
  settled(_session: string, then: () => void): () => void {
    then();
    return () => {};
  }

  close(): void {
    this.#db.close();
  }

  #putMember(session: string, { id, secrets, groups }: MemberRecord): void {
    this.#run("INSERT OR REPLACE INTO member (session, id, secrets, groups) VALUES (?, ?, ?, ?)", session, id, JSON.stringify(secrets), JSON.stringify(groups));
  }

  #transact<T>(run: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK"); // SQLite may have done so itself, as when the disk is full.
      throw error;
    }
  }

  #prepare(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, (statement = this.#db.prepare(sql)));
    return statement;
  }
  #run(sql: string, ...values: SQLInputValue[]): void {
    this.#prepare(sql).run(...values);
  }
  #get(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.#prepare(sql).get(...values);
  }
  #all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.#prepare(sql).all(...values);
  }
}

const responseOf = ({ seq, member, submission, data, at }: Row): ResponseRecord => ({ seq, member, submission, data, at });
