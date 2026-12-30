/**
 * Decides one buzzer round from what the relay reported and nothing else: no clocks, no timers, no names. The same
 * round and events therefore always give the same decision, live or from a saved trace.
 */

/** `arrival` ranks by relay receipt. `compensated` subtracts an estimate of each player's upstream delay first. */
export type Policy = "arrival" | "compensated";
/** Most a player can gain. More would reward very slow, or deliberately delayed, connections. */
export const CAP_MS = 75;
/** Presses this close together are a tie under compensation, whose estimates are no more exact than this. */
export const TIE_MS = 10;
/** How long after the first press others can still overtake it. Longer than the cap and the tie margin together. */
export const WINDOW_MS = 100;

export type Round = {
  readonly id: string;
  /** Relay time. */
  readonly openAt: number;
  readonly policy: Policy;
  /** Round trip per player, frozen before the round opened. Empty under `arrival`. */
  readonly baselines: Readonly<Record<string, number>>;
};
export type Press = { readonly player: string; readonly id: string; readonly round: string; readonly seq: number; readonly receivedAt: number };
export type RoundEvent =
  | ({ readonly type: "press" } & Press)
  /** The relay's word that every press received up to `deadline` has been seen. */
  | { readonly type: "marked"; readonly deadline: number }
  /** The player is on a new connection, which the frozen round trip says nothing about. */
  | { readonly type: "reconnected"; readonly player: string }
  | { readonly type: "void"; readonly reason: string };

export type Candidate = Press & { readonly estimatedAt: number };
export type Refusal = "stale" | "early" | "duplicate" | "late" | "unmeasured";
export type State = {
  readonly round: Round;
  readonly status: "open" | "closing" | "won" | "tied" | "void";
  readonly candidates: readonly Candidate[];
  /** Relay time through which presses count. Set by the first one. */
  readonly deadline?: number;
  /** One when won, several when tied. */
  readonly winners: readonly Candidate[];
  readonly reason?: string;
  /** Why the last press did not count. */
  readonly refused?: Refusal;
};

/** Compensates everyone or no one. A player who was never measured would otherwise compete on different terms. */
export function openRound(id: string, openAt: number, wanted: Policy, players: Iterable<string>, rtts: ReadonlyMap<string, number>): State {
  const measured = [...players].map((player) => [player, rtts.get(player)] as const);
  const policy = wanted === "compensated" && measured.every(([, rtt]) => rtt !== undefined) ? "compensated" : "arrival";
  const baselines = policy === "compensated" ? Object.fromEntries(measured as [string, number][]) : {};
  return { round: { id, openAt, policy, baselines }, status: "open", candidates: [], winners: [] };
}

export const settled = ({ status }: State): boolean => status !== "open" && status !== "closing";

export function step({ refused: _, ...state }: State, event: RoundEvent): State {
  if (event.type === "press") return press(state, event);
  if (settled(state)) return state;
  if (event.type === "reconnected") {
    const { [event.player]: _, ...baselines } = state.round.baselines;
    return { ...state, round: { ...state.round, baselines } };
  }
  if (event.type === "void") return { ...state, status: "void", reason: event.reason };
  if (state.deadline === undefined || event.deadline < state.deadline) return state;
  const [best] = state.candidates;
  const winners = state.candidates.filter(({ estimatedAt }) => estimatedAt - best!.estimatedAt <= TIE_MS);
  return { ...state, status: winners.length > 1 ? "tied" : "won", winners };
}

function press(state: State, event: { type: "press" } & Press): State {
  const { type: _, ...input } = event;
  const { round, candidates, deadline } = state;
  const refuse = (refused: Refusal): State => ({ ...state, refused });
  if (input.round !== round.id) return refuse("stale");
  if (input.receivedAt < round.openAt) return refuse("early");
  if (candidates.some(({ player, id }) => player === input.player || id === input.id)) return refuse("duplicate");
  if (settled(state) || (deadline !== undefined && input.receivedAt > deadline)) return refuse("late");

  if (round.policy === "arrival") {
    // Presses come in the order of receipt, so nothing can overtake the first.
    const only = { ...input, estimatedAt: input.receivedAt };
    return { ...state, status: "won", candidates: [only], winners: [only] };
  }
  const rtt = Object.hasOwn(round.baselines, input.player) ? round.baselines[input.player] : undefined;
  if (rtt === undefined) return refuse("unmeasured");
  const estimatedAt = Math.max(round.openAt, input.receivedAt - Math.min(rtt / 2, CAP_MS));
  return {
    ...state, status: "closing", deadline: deadline ?? input.receivedAt + WINDOW_MS,
    candidates: [...candidates, { ...input, estimatedAt }].sort((a, b) => a.estimatedAt - b.estimatedAt || a.seq - b.seq),
  };
}

/** Whether a trace needs this event to reach the same decision. At most a few per player ever do. */
export function matters(before: State, event: RoundEvent, after: State): boolean {
  if (settled(before)) return false;
  if (event.type === "reconnected") return Object.hasOwn(before.round.baselines, event.player);
  return event.type !== "press" || !after.refused;
}

/** A round and what happened in it, as saved by the host page. */
export type Trace = { readonly round: Round; readonly events: readonly RoundEvent[] };
export const replay = ({ round, events }: Trace): State =>
  events.reduce(step, { round, status: "open", candidates: [], winners: [] } as State);
