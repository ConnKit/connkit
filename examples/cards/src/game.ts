/**
 * Highest card takes the trick. Everyone at the table plays one card face down, then all are turned over.
 * Pure: the host page saves each new game before it tells anyone about it.
 */
export type Seat = {
  readonly id: string; readonly score: number;
  /** Known to this player and the host only. */
  readonly hand: readonly number[];
  /** Face down until everyone has played. */
  readonly played: number | null;
};
export type Trick = { readonly round: number; readonly cards: readonly { id: string; card: number }[]; readonly winner: string };
/** The whole of it, secrets included. This is what a checkpoint holds. */
export type Game = {
  readonly phase: "lobby" | "playing" | "over";
  /** Goes up with every trick and never back, so that a late card cannot count for the next one. */
  readonly round: number;
  readonly names: Readonly<Record<string, string>>;
  readonly seats: readonly Seat[];
  readonly last: Trick | null;
};
/** What everyone may know. */
export type Table = {
  readonly phase: Game["phase"]; readonly round: number;
  readonly seats: readonly { id: string; name: string; score: number; cards: number; played: boolean }[];
  readonly last: { readonly round: number; readonly cards: readonly { name: string; card: number }[]; readonly winner: string } | null;
};
export type Hand = { round: number; cards: readonly number[]; played: number | null };

export const HAND = 5;
export const SEATS = 10;
const CARDS = 60;

export const newGame = (): Game => ({ phase: "lobby", round: 0, names: {}, seats: [], last: null });
export const nameOf = (game: Game, id: string): string => game.names[id] ?? `Player ${id.slice(1)}`;

export function shuffled(random: (below: number) => number): number[] {
  const deck = Array.from({ length: CARDS }, (_, i) => i + 1);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

export function deal(game: Game, players: readonly string[], deck: readonly number[]): Game {
  if (game.phase === "playing" || players.length === 0) return game;
  const seats = players.slice(0, SEATS).map((id, i) => ({
    id, score: 0, played: null, hand: deck.slice(i * HAND, (i + 1) * HAND).sort((a, b) => a - b),
  }));
  return { ...game, phase: "playing", round: game.round + 1, seats, last: null };
}

export function rename(game: Game, id: string, name: string): Game {
  return game.names[id] === name ? game : { ...game, names: { ...game.names, [id]: name } };
}

/** The same game if the card does not count. Safe to repeat. */
export function play(game: Game, id: string, round: number, card: number): Game {
  const seat = game.seats.find((seat) => seat.id === id);
  if (game.phase !== "playing" || round !== game.round || !seat || seat.played !== null || !seat.hand.includes(card)) return game;
  return turn({
    ...game, seats: game.seats.map((other) => (other === seat ? { ...seat, played: card, hand: seat.hand.filter((held) => held !== card) } : other)),
  });
}

/** Only these players are still in the room. */
export function keep(game: Game, present: (id: string) => boolean): Game {
  const seats = game.seats.filter(({ id }) => present(id));
  const names = Object.fromEntries(Object.entries(game.names).filter(([id]) => present(id)));
  if (seats.length === game.seats.length && Object.keys(names).length === Object.keys(game.names).length) return game;
  return turn({ ...game, names, seats });
}

/** Turns the cards over once everyone has played. */
function turn(game: Game): Game {
  if (game.phase !== "playing") return game;
  if (game.seats.length === 0) return { ...game, phase: "over" };
  if (game.seats.some(({ played }) => played === null)) return game;
  const cards = game.seats.map(({ id, played }) => ({ id, card: played! }));
  const winner = cards.reduce((best, next) => (next.card > best.card ? next : best)).id;
  const seats = game.seats.map((seat) => ({ ...seat, played: null, score: seat.score + (seat.id === winner ? 1 : 0) }));
  const over = seats.every(({ hand }) => hand.length === 0);
  return { ...game, phase: over ? "over" : "playing", round: game.round + (over ? 0 : 1), seats, last: { round: game.round, cards, winner } };
}

/** Written out field by field, so that nothing added to `Game` becomes public by accident. */
export function tableOf(game: Game): Table {
  const { phase, round, last } = game;
  return {
    phase, round,
    seats: game.seats.map(({ id, score, hand, played }) => ({ id, name: nameOf(game, id), score, cards: hand.length, played: played !== null })),
    last: last && { round: last.round, winner: nameOf(game, last.winner), cards: last.cards.map(({ id, card }) => ({ name: nameOf(game, id), card })) },
  };
}
export function handOf(game: Game, id: string): Hand | undefined {
  const seat = game.phase === "playing" ? game.seats.find((seat) => seat.id === id) : undefined;
  return seat && { round: game.round, cards: seat.hand, played: seat.played };
}
