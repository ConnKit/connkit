export type Ballot = { readonly id: number; readonly title: string; readonly choices: readonly string[] };

/** Counts one question on the host. Each player has one vote, which stays as it was cast. */
export class Tally {
  readonly ballot: Ballot;
  readonly #votes = new Map<string, number>();
  #open = true;

  constructor(ballot: Ballot) {
    this.ballot = ballot;
  }

  /** The vote that counts for this player, or undefined if they have none. Safe to repeat. */
  cast(player: string, ballot: number, choice: number): number | undefined {
    const known = this.#votes.get(player);
    if (known !== undefined || !this.#open || ballot !== this.ballot.id || !(choice in this.ballot.choices)) return known;
    this.#votes.set(player, choice);
    return choice;
  }

  voteOf(player: string): number | undefined {
    return this.#votes.get(player);
  }

  close(): void {
    this.#open = false;
  }

  get open(): boolean {
    return this.#open;
  }

  /** Votes per choice, zeroes included. */
  get counts(): number[] {
    const counts = this.ballot.choices.map(() => 0);
    for (const choice of this.#votes.values()) counts[choice]!++;
    return counts;
  }
}
