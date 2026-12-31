import { createClient, type Validator } from "@connkit/sdk";

export interface Buzzer {
  input: {
    name: string;
    /** How the round opened on this phone. */
    opened: { round: string; lateMs: number; synchronized: boolean };
    buzz: { round: string; id: string };
  };
  output: {
    /** `at` is relay time, slightly in the future. */
    open: { round: string; at: number };
    early: { id: string };
    /** Only to those who won, or share a tie. */
    accepted: { id: string };
    result: { round: string; winners: string[] };
    void: null;
  };
}

/** Later than this, a phone has had a noticeable disadvantage. */
export const LATE_MS = 50;

const NAME_LENGTH = 20;
const record = (data: unknown): Record<string, unknown> => {
  if (typeof data !== "object" || data === null) throw new Error("Expected an object");
  return data as Record<string, unknown>;
};
const text = (value: unknown, max: number): string => {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) throw new Error("Expected short text");
  return value.trim();
};
const number = (value: unknown): number => {
  if (typeof value !== "number") throw new Error("Expected a number");
  return value;
};
const id = (data: unknown) => ({ id: text(record(data).id, 64) });
const name: Validator<string> = (data) => text(data, NAME_LENGTH);

/** For a page that uses another relay than the server it came from. */
const setting = (name: string) => globalThis.document?.querySelector<HTMLMetaElement>(`meta[name="connkit-${name}"]`)?.content;
const endpoint = setting("endpoint");

/** Players can send anything, so the host checks every input. */
export const app = createClient<Buzzer>({
  appId: setting("app") ?? "buzzer", ...(endpoint ? { endpoint } : {}),
  validate: {
    input: {
      name,
      opened: (data) => ({ round: text(record(data).round, 64), lateMs: number(record(data).lateMs), synchronized: record(data).synchronized === true }),
      buzz: (data) => ({ round: text(record(data).round, 64), ...id(data) }),
    },
    output: {
      open: (data) => ({ round: text(record(data).round, 64), at: number(record(data).at) }),
      early: id,
      accepted: id,
      result: (data) => {
        const { round, winners } = record(data);
        if (!Array.isArray(winners)) throw new Error("Expected winners");
        return { round: text(round, 64), winners: winners.map((winner) => text(winner, NAME_LENGTH)) };
      },
    },
  },
});

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
export const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));
