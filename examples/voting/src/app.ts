import { createClient } from "@connkit/sdk";

export interface Voting {
  /** Votes go to the relay, which counts them, and not to the host page. */
  input: object;
  output: object;
  /** The last question that was closed. */
  state: { title: string; results: [choice: string, votes: number][] } | null;
}

export const app = createClient<Voting>({ appId: "voting" });

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
export const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));
