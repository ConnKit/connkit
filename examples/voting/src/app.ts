import { createClient } from "@connkit/sdk";
import type { Ballot } from "./tally.ts";

export interface Voting {
  input: { vote: { ballot: number; choice: number } };
  output: {
    /** The current question. `vote` is what the host has counted for the receiver. */
    ballot: Ballot & { vote: number | null };
    result: { ballot: number; counts: number[] };
  };
}

/** Players can send anything, so the host checks every input. */
export const app = createClient<Voting>({
  appId: "voting",
  validate: {
    input: {
      vote(data) {
        const { ballot, choice } = data as Record<string, unknown>;
        if (!Number.isInteger(ballot) || !Number.isInteger(choice)) throw new Error("Expected a vote");
        return { ballot: ballot as number, choice: choice as number };
      },
    },
  },
});

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
export const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));
