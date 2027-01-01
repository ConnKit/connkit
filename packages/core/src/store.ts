import type { CollectionKind, Json, SnapshotKind, Target } from "@connkit/protocol";

/** Who may write. Both numbers only grow, so a relay or host that has been overtaken can never match again. */
export type Authority = { readonly session: string; readonly epoch: number; readonly generation: number };

/** Times are wall-clock milliseconds, since the relay's own clock starts anew with the process. */
export type RoomRecord = Authority & {
  readonly app: string; readonly code: string; readonly capacity: number; readonly joined: number;
  /** When the room ends unless a host is ready before. Null while it is active. */
  readonly deadline: number | null;
  /** Digest of the recovery code. */
  readonly recovery: string | null;
  /** Digests of what earlier hosts had, to tell them why they are refused. */
  readonly retired: readonly string[];
};
/** `secrets` holds digests. The host has a record too. */
export type MemberRecord = { readonly id: string; readonly secrets: readonly string[]; readonly groups: readonly string[] };
/** `data` is JSON text. */
export type SnapshotRecord = { readonly revision: number; readonly generation: number; readonly schema: number; readonly savedAt: number; readonly data: string };
export type CollectionRecord = {
  readonly id: string; readonly key: string; readonly target: Target; readonly prompt: Json; readonly kind: CollectionKind;
  /** `expired` has lost its responses and only remembers that it existed. */
  readonly status: "open" | "closed" | "expired";
  readonly closesAt: number; readonly expiresAt: number | null;
  readonly revision: number; readonly total: number; readonly bytes: number;
  /** Per choice, in their order. */
  readonly counts: readonly number[];
};
/** `seq` counts from 1 without gaps, in the order of commits. */
export type ResponseRecord = { readonly seq: number; readonly member: string; readonly submission: string; readonly data: string; readonly at: number };
export type StoredRoom = { room: RoomRecord; members: MemberRecord[]; collections: CollectionRecord[] };

/** The room has another owner or another host by now, or is gone. */
export class Fenced extends Error {
  override readonly name = "Fenced";
}

/**
 * Keeps rooms for one relay. Calls are synchronous. A write that returns is either committed or will be, in the order of
 * the calls for its room, unless the process ends or the room is lost first. `settled` tells when. The relay holds back
 * every frame that depends on a write until then, so whatever is acknowledged is as durable as the store. A write that
 * throws has changed nothing. Records are values: neither side changes one that it passed on.
 */
export interface Store {
  readonly durability: "memory" | "disk";
  /** Takes over stored rooms by raising their epoch: every one, or only those named. Leaves out what it does not have. */
  open(sessions?: readonly string[]): StoredRoom[];
  create(room: RoomRecord, members: readonly MemberRecord[]): void;
  /**
   * All or nothing. Throws `Fenced`, before calling `change`, unless `authority` is the current one. `required` is for what
   * has happened already, such as a player leaving. A store that commits later takes that on however far it is behind.
   */
  write<T>(authority: Authority, change: (tx: Transaction) => T, required?: boolean): T;
  /** Forgets everything about a room, if it exists. Throws `Fenced` unless `authority` is the current one. */
  remove(authority: Authority): void;
  snapshot(session: string, kind: SnapshotKind): SnapshotRecord | undefined;
  response(session: string, collection: string, member: string, submission: string): ResponseRecord | undefined;
  /** What one member submitted, in order. */
  submitted(session: string, collection: string, member: string): ResponseRecord[];
  /** Those with `after < seq <= until`, in order. */
  responses(session: string, collection: string, after: number, until: number, limit: number): ResponseRecord[];
  /** Runs `then` once everything written for this room so far is committed: at once, if it already is. Never if the room is lost. Returns what cancels it. */
  settled(session: string, then: () => void): () => void;
  /** For a store that commits later. `lost` hears of a room whose accepted writes were refused: another process owns it by now. */
  watch?(lost: (session: string) => void): void;
  close(): void;
}

export interface Transaction {
  room(changes: Partial<Pick<RoomRecord, "joined" | "generation" | "deadline" | "recovery" | "retired">>): void;
  member(record: MemberRecord): void;
  /** Its responses stay. */
  removeMember(id: string): void;
  /** False, without a change, if the stored revision is not `expected`. None counts as 0. */
  snapshot(kind: SnapshotKind, expected: number, record: SnapshotRecord): boolean;
  collection(record: CollectionRecord): void;
  respond(collection: string, record: ResponseRecord): void;
  removeResponses(collection: string): void;
}
