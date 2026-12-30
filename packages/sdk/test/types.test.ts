import { test } from "node:test";
import { createClient, type HostRoom, type Participant } from "../src/index.ts";

interface Quiz {
  input: { buzz: { round: number }; name: string };
  output: { open: { round: number }; accepted: { id: string } };
}

// Checked by `pnpm typecheck`. Never called.
export async function wrongDirectionsDoNotCompile(room: HostRoom<Quiz>, player: Participant<Quiz>): Promise<void> {
  room.on("buzz", (from, data, timing) => {
    const round: number = data.round;
    from.send("accepted", { id: `${round}-${timing.seq}` });
    // @ts-expect-error players send inputs, hosts do not
    from.send("buzz", { round: 1 });
    // @ts-expect-error wrong payload
    from.send("accepted", { round: 1 });
  });
  room.broadcast("open", { round: 1 });
  // @ts-expect-error output events never arrive at the host
  room.on("open", () => {});
  // @ts-expect-error input events are not broadcast
  room.broadcast("buzz", { round: 1 });
  // @ts-expect-error unknown event
  room.broadcast("missing", {});

  player.send("name", "Ada");
  player.on("open", ({ round }) => round.toFixed());
  // @ts-expect-error input events never arrive at a player
  player.on("buzz", () => {});
  // @ts-expect-error players cannot send outputs
  player.send("open", { round: 1 });
  // @ts-expect-error payload is required
  player.send("name");
  // @ts-expect-error only the host can close or broadcast
  player.close();

  const either = "name" as "name" | "buzz";
  // @ts-expect-error the payload must match whichever event it turns out to be
  player.send(either, "Ada");

  createClient<Quiz>({ appId: "quiz", validate: { input: { name: String } } });
  // @ts-expect-error a validator must return the declared type
  createClient<Quiz>({ appId: "quiz", validate: { input: { name: Number } } });
}

interface Payloads {
  input: {
    fine: { list: readonly { at?: number }[]; tag: "a" | null };
    date: Date; nested: { when: Date }; map: Map<string, number>; anything: unknown;
  };
  output: object;
}
export function onlyJsonPayloadsCompile(player: Participant<Payloads>): void {
  player.send("fine", { list: [{}, { at: 1 }], tag: null });
  player.send("anything", { x: 1 });
  // @ts-expect-error arrives as a string
  player.send("date", new Date());
  // @ts-expect-error also when nested
  player.send("nested", { when: new Date() });
  // @ts-expect-error arrives as {}
  player.send("map", new Map<string, number>());
}

test("types are checked by tsc", () => {});
