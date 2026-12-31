import { createClient } from "@connkit/sdk";
import type { Game, Hand, Table } from "./game.ts";

export interface Cards {
  input: { name: string; play: { round: number; card: number } };
  output: {
    /** To one player. Null for someone who only watches. */
    hand: Hand | null;
    /** To the group at the table: everyone has a card to choose. */
    turn: { round: number };
  };
  state: Table;
  checkpoint: Game;
}
export const TABLE = "table";

const whole = (x: unknown): number => {
  if (!Number.isSafeInteger(x)) throw new Error("Expected a whole number");
  return x as number;
};

/** For a page that uses another relay than the server it came from. */
const setting = (name: string) => globalThis.document?.querySelector<HTMLMetaElement>(`meta[name="connkit-${name}"]`)?.content;
const endpoint = setting("endpoint");

export const app = createClient<Cards>({
  appId: setting("app") ?? "cards", ...(endpoint ? { endpoint } : {}),
  // Raise this when an older page could no longer read what a newer one saves.
  checkpoint: { schema: 1 },
  validate: {
    // Players can send anything, so the host checks every input.
    input: {
      name(data) {
        if (typeof data !== "string" || data.trim() === "" || data.length > 20) throw new Error("Expected a name");
        return data.trim();
      },
      play(data) {
        const { round, card } = data as Record<string, unknown>;
        return { round: whole(round), card: whole(card) };
      },
    },
  },
});
export const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));
export const codeOf = (error: unknown): string | undefined => (error as { code?: string } | undefined)?.code;
