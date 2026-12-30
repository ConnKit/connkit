import { StrictMode, useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { Participant } from "@connkit/sdk";
import { Connection, useConnection, useParticipant } from "@connkit/react";
import { app, describe, type Cards } from "./app.ts";
import type { Hand } from "./game.ts";

/** The hand and what this player has done with it. It is private, so it comes as a message and not with the public state. */
class Seat {
  readonly player: Participant<Cards>;
  hand: Hand | null = null;
  /** Sent, and not confirmed yet. */
  pending: number | undefined;
  readonly #listeners = new Set<() => void>();

  constructor(player: Participant<Cards>, name: string) {
    this.player = player;
    const introduce = () => void player.send("name", name);
    introduce();
    player.on("hand", (hand) => {
      this.hand = hand;
      this.pending = undefined; // Whatever it says is what the host has saved.
      this.#changed();
    });
    player.on("turn", () => void navigator.vibrate?.(80));
    player.onConnection((state) => {
      if (state === "online") introduce();
    });
    player.onHostChange((online) => {
      if (online) introduce();
    });
  }
  play(card: number): void {
    if (!this.hand || this.player.send("play", { round: this.hand.round, card }) !== "SENT") return;
    this.pending = card;
    this.#changed();
  }
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }
  #changed(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

const connection = new Connection<Participant<Cards>>();
const seats = new WeakMap<Participant<Cards>, Seat>();
const link = new URLSearchParams(location.search).get("code") ?? undefined;
const attach = (player: Participant<Cards>) => {
  seats.set(player, new Seat(player, remembered() || "Player"));
  return player;
};
void connection.open(async () => {
  const player = await app.resume(link);
  return player && attach(player);
});

function Page() {
  const state = useConnection(connection);
  if (state.phase === "opening") return <p id="status" role="status">Connecting…</p>;
  if (state.phase === "open") return <Play seat={seats.get(state.room)!} />;
  const join = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    remember(String(data.get("name")));
    void connection.open(async () => attach(await app.join(String(data.get("code")))));
  };
  return (
    <form onSubmit={join}>
      <label>Room code <input name="code" required minLength={4} maxLength={16} defaultValue={link} autoComplete="off" autoCapitalize="characters" spellCheck={false} /></label>
      <label>Your name <input name="name" required maxLength={20} defaultValue={remembered()} autoComplete="nickname" /></label>
      <button>Join</button>
      <p id="status" role="status">{state.error === undefined ? "" : describe(state.error)}</p>
    </form>
  );
}

function Play({ seat }: { seat: Seat }) {
  const { player } = seat;
  const { connected, hostOnline, state } = useParticipant(player);
  const [{ hand, pending }, update] = useState({ hand: seat.hand, pending: seat.pending });
  useEffect(() => {
    const read = () => update({ hand: seat.hand, pending: seat.pending });
    read(); // It may have changed between the first render and now.
    return seat.subscribe(read);
  }, [seat]);
  const waiting = !connected || !hostOnline;
  const status = !connected ? "Reconnecting…" : !hostOnline ? "The game is paused. Keep this page open."
    : pending !== undefined ? "Sending…" : state?.phase === "over" ? "Game over"
    : !hand ? (state?.phase === "playing" ? "You are watching this game" : "Wait for the cards")
    : hand.played !== null ? `You played ${hand.played}` : "Play a card";
  return (
    <>
      <p id="status" role="status">{status}</p>
      {hand && (
        <div id="hand" role="group" aria-label="Your cards">
          {hand.cards.map((card) => (
            <button key={card} disabled={waiting || pending !== undefined || hand.played !== null} onClick={() => seat.play(card)}>{card}</button>
          ))}
        </div>
      )}
      {state?.last && <p id="last">{state.last.winner} took trick {state.last.round}: {state.last.cards.map(({ name, card }) => `${name} ${card}`).join(", ")}</p>}
      {state && state.seats.length > 0 && (
        <ul id="players">{state.seats.map(({ id, name, score, played }) => (
          <li key={id} aria-current={id === player.id}>{name}<small>{score} won{played && " · played"}</small></li>
        ))}</ul>
      )}
    </>
  );
}

function remembered(): string {
  try {
    return sessionStorage.getItem("cards-name") ?? "";
  } catch {
    return "";
  }
}
function remember(value: string): void {
  try {
    sessionStorage.setItem("cards-name", value);
  } catch {
    // Storage is blocked. The name is asked for again after a reload.
  }
}

createRoot(document.getElementById("root")!).render(<StrictMode><Page /></StrictMode>);
