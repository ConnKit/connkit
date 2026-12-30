import { createClient } from "@connkit/sdk";

export interface Suggestions {
  /** Answers go to the relay, which keeps them until the host page reads them. */
  input: object;
  output: object;
  /** The answer that the host chose to show to everyone. */
  state: { shown: string | null };
}

export const app = createClient<Suggestions>({ appId: "suggestions" });
/** Per player and question. */
export const ANSWERS = 5;

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
export const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));
