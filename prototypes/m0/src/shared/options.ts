import type { Clock, Ids } from "./ports.ts";

export interface RelayOptions {
  clock: Clock;
  ids: Ids;
  staticDir?: string;
  /** Transport-level ping period and the number of missed replies tolerated. */
  heartbeatMs?: number;
  heartbeatMisses?: number;
}

/** Specification defaults. */
export const LIFECYCLE = {
  helloMs: 5_000,
  ticketMs: 30_000,
  participantGraceMs: 90_000,
  hostGraceMs: 15 * 60_000,
  heartbeatMs: 10_000,
  heartbeatMisses: 3,
} as const;

export interface RunningRelay {
  port: number;
  connections(): number;
  close(): Promise<void>;
}
