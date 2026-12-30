import type { DatabaseSync } from "node:sqlite";

/**
 * One step per released schema, oldest first. A step that was released never changes, because files that already took it
 * will not take it again. Append a new one instead.
 */
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE room (
     session TEXT PRIMARY KEY, app TEXT NOT NULL, code TEXT NOT NULL, capacity INTEGER NOT NULL, joined INTEGER NOT NULL,
     epoch INTEGER NOT NULL, generation INTEGER NOT NULL, deadline REAL, recovery TEXT, retired TEXT NOT NULL,
     UNIQUE (app, code)
   ) STRICT;
   CREATE TABLE member (
     session TEXT NOT NULL REFERENCES room ON DELETE CASCADE, id TEXT NOT NULL, secrets TEXT NOT NULL, groups TEXT NOT NULL,
     PRIMARY KEY (session, id)
   ) STRICT;
   CREATE TABLE snapshot (
     session TEXT NOT NULL REFERENCES room ON DELETE CASCADE, kind TEXT NOT NULL, revision INTEGER NOT NULL,
     generation INTEGER NOT NULL, schema INTEGER NOT NULL, saved_at REAL NOT NULL, data TEXT NOT NULL,
     PRIMARY KEY (session, kind)
   ) STRICT;`,
  `CREATE TABLE collection (
     session TEXT NOT NULL REFERENCES room ON DELETE CASCADE, id TEXT NOT NULL, key TEXT NOT NULL, definition TEXT NOT NULL,
     status TEXT NOT NULL, closes_at REAL NOT NULL, expires_at REAL, revision INTEGER NOT NULL, total INTEGER NOT NULL,
     bytes INTEGER NOT NULL, counts TEXT NOT NULL,
     PRIMARY KEY (session, id), UNIQUE (session, key)
   ) STRICT;
   CREATE TABLE response (
     session TEXT NOT NULL, collection TEXT NOT NULL, seq INTEGER NOT NULL, member TEXT NOT NULL, submission TEXT NOT NULL,
     data TEXT NOT NULL, at REAL NOT NULL,
     PRIMARY KEY (session, collection, seq), UNIQUE (session, collection, member, submission),
     FOREIGN KEY (session, collection) REFERENCES collection ON DELETE CASCADE
   ) STRICT;`,
];

/** Brings a file up to date, each step in one transaction. Throws on a file from a later version. */
export function migrate(db: DatabaseSync, migrations: readonly string[] = MIGRATIONS): void {
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (version > migrations.length) throw new Error(`Written by a newer version of ConnKit (schema ${version}, this one knows ${migrations.length})`);
  for (let step = version; step < migrations.length; step++) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migrations[step]!);
      db.exec(`PRAGMA user_version = ${step + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
