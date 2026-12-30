/** Fewer than this and one delayed answer could pass for the real round trip. */
const NEEDED = 3;
const WINDOW = 8;

export type Measurement = { rttMs: number; jitterMs: number; ageMs: number };

/** Round-trip time of one connection, from the relay's clock alone, so a client cannot state it. It can still delay it. */
export class Probe {
  #count = 0;
  #sent = new Map<string, number>();
  #samples: { rtt: number; at: number }[] = [];

  /** The ID to send. Only the newest few can still be answered. */
  start(now: number): string {
    const id = String(++this.#count);
    this.#sent.set(id, now);
    if (this.#sent.size > WINDOW) this.#sent.delete(this.#sent.keys().next().value!);
    return id;
  }

  answer(id: string, now: number): void {
    const at = this.#sent.get(id);
    if (at === undefined) return;
    this.#sent.delete(id);
    this.#samples.push({ rtt: now - at, at: now });
    if (this.#samples.length > WINDOW) this.#samples.shift();
  }

  /** Low-delay baseline: the median of the three fastest recent samples. */
  measure(now: number): Measurement | undefined {
    if (this.#samples.length < NEEDED) return undefined;
    const rtts = this.#samples.map(({ rtt }) => rtt).sort((a, b) => a - b);
    const rttMs = rtts[1]!;
    const jitterMs = rtts.reduce((sum, rtt) => sum + Math.abs(rtt - rttMs), 0) / rtts.length;
    return { rttMs: round(rttMs), jitterMs: round(jitterMs), ageMs: round(now - this.#samples.at(-1)!.at) };
  }
}

const round = (ms: number): number => Math.round(ms * 1000) / 1000;
