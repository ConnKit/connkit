import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { AppEvents, HostRoom, Participant, Player, Question, StateOf } from "@connkit/sdk";
import type { AnyRoom, Connection, ConnectionState } from "./connection.ts";

export { Connection, type ConnectionState } from "./connection.ts";

/** Where this page stands. Render the room from it once the phase is `open`. */
export function useConnection<R extends AnyRoom>(connection: Connection<R>): ConnectionState<R> {
  const read = () => connection.state;
  return useSyncExternalStore(connection.subscribe, read, read);
}

export type PlayerView = { readonly id: string; readonly online: boolean; readonly groups: readonly string[] };
export type HostView<A extends AppEvents> = {
  readonly connected: boolean;
  /** `restoring` until `ready` was called after a takeover or a reload. */
  readonly status: "active" | "restoring";
  readonly players: readonly PlayerView[];
  readonly state: StateOf<A> | undefined;
};
export type QuestionView = Pick<Question, "id" | "kind" | "prompt" | "choices" | "closesAt" | "submitted" | "remaining" | "submit">;
export type ParticipantView<A extends AppEvents> = {
  readonly connected: boolean;
  readonly hostOnline: boolean;
  readonly state: StateOf<A> | undefined;
  readonly questions: readonly QuestionView[];
};

const viewPlayer = ({ id, online, groups }: Player<any>): PlayerView => ({ id, online, groups });
const viewHost = <A extends AppEvents>(room: HostRoom<A>): HostView<A> =>
  ({ connected: room.connected, status: room.status, players: [...room.players.values()].map(viewPlayer), state: room.state });
const viewQuestion = (question: Question): QuestionView => {
  const { id, kind, prompt, choices, closesAt, submitted, remaining } = question;
  return { id, kind, prompt, choices, closesAt, submitted, remaining, submit: (data) => question.submit(data) };
};
const viewParticipant = <A extends AppEvents>(player: Participant<A>): ParticipantView<A> =>
  ({ connected: player.connected, hostOnline: player.hostOnline, state: player.state, questions: player.questions.map(viewQuestion) });

/**
 * One view per room, shared by all components and replaced on a change. A room is mutable, so its own properties are of
 * no use to React, which compares what it is given.
 */
class Source<V> {
  readonly #room: AnyRoom;
  readonly #make: () => V;
  readonly #listeners = new Set<() => void>();
  #view: V | undefined;
  #stop: (() => void) | undefined;

  constructor(room: AnyRoom, make: () => V) {
    this.#room = room;
    this.#make = make;
  }
  readonly read = (): V => {
    // Without a subscription nobody would say that this is out of date. It must still be the same object within a render.
    if (!this.#stop) this.#listen();
    return (this.#view ??= this.#make());
  };
  /** For as long as the room lives, which costs one listener. Components come and go. */
  #listen(): void {
    this.#stop = this.#room.onChange(() => {
      this.#view = undefined;
      for (const listener of [...this.#listeners]) listener();
    });
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
}
const sources = new WeakMap<AnyRoom, Source<any>>();
function useView<V>(room: AnyRoom, make: () => V): V {
  let source = sources.get(room) as Source<V> | undefined;
  if (!source) sources.set(room, (source = new Source(room, make)));
  return useSyncExternalStore(source.subscribe, source.read, source.read);
}

/** What a host page shows of its room. Renders again whenever any of it changes. */
export const useHost = <A extends AppEvents>(room: HostRoom<A>): HostView<A> => useView(room, () => viewHost(room));
/** The same for a player. */
export const useParticipant = <A extends AppEvents>(player: Participant<A>): ParticipantView<A> => useView(player, () => viewParticipant(player));

/**
 * Calls the latest `listener` while the component is mounted, for effects such as a sound. What arrives before or after
 * is not repeated, so keep the state of a game outside of components, or in the public state.
 */
export function useSubscription<T extends unknown[]>(subscribe: (listener: (...args: T) => void) => () => void, listener: (...args: T) => void, deps: readonly unknown[]): void {
  const latest = useRef(listener);
  useEffect(() => void (latest.current = listener));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `subscribe` is normally written inline. Its inputs are in `deps`.
  const start = useCallback(() => subscribe((...args) => latest.current(...args)), deps);
  useEffect(start, [start]);
}
