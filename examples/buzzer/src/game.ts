import { createClient, type Validator } from "@connkit/sdk";

export interface Buzzer {
  input: { name: string; buzz: { round: number; id: string } };
  output: { open: { round: number }; accepted: { id: string }; result: { round: number; winner: string } };
}

const NAME_LENGTH = 20;
const record = (data: unknown): Record<string, unknown> => {
  if (typeof data !== "object" || data === null) throw new Error("Expected an object");
  return data as Record<string, unknown>;
};
const round = (data: unknown): number => {
  const value = record(data).round;
  if (!Number.isInteger(value)) throw new Error("Expected a round");
  return value as number;
};
const text = (value: unknown, max: number): string => {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) throw new Error("Expected short text");
  return value.trim();
};
const name: Validator<string> = (data) => text(data, NAME_LENGTH);

/** Players can send anything, so the host checks every input. */
export const app = createClient<Buzzer>({
  appId: "buzzer",
  validate: {
    input: { name, buzz: (data) => ({ round: round(data), id: text(record(data).id, 64) }) },
    output: {
      open: (data) => ({ round: round(data) }),
      accepted: (data) => ({ id: text(record(data).id, 64) }),
      result: (data) => ({ round: round(data), winner: text(record(data).winner, NAME_LENGTH) }),
    },
  },
});

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
export const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));
