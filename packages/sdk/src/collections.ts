import type { CollectionInfo, CollectionReply, Json, OpenCollection, Page, Receipt, Submitted, Target } from "@connkit/protocol";
import type { Session } from "./session.ts";

type Settings = {
  /** Everyone by default. For a group, membership at the time of answering counts. */
  target?: Target;
  /** Anything players need to show the question. Up to 4 KiB of JSON. */
  prompt: Json;
  /** Up to a day. */
  durationMs: number;
};
export type PollSettings = Settings & { choices: readonly string[] };
export type BoxSettings = Settings & {
  /** Size of one answer as JSON, up to 2048. */
  maxBytes?: number;
  /** Answers per player, up to 100. One by default. */
  maxPerMember?: number;
};
export type PollResults = {
  /** Votes per choice, zeroes included. */
  readonly counts: Readonly<Record<string, number>>;
  readonly total: number;
  /** Voting is over, so these will not change. */
  readonly final: boolean;
};
export type Answer = {
  /** Unique in the collection, so saving by it makes reading a page twice harmless. */
  readonly id: string;
  readonly memberId: string;
  /** Written by a player. Check it, and never show it as HTML. */
  readonly data: unknown;
  /** Wall-clock milliseconds of the relay. */
  readonly at: number;
};
export type AnswerPage = {
  readonly items: readonly Answer[];
  /** Pass this as `after` to go on. */
  readonly next: string;
  /** Pass this as `until` to finish with what existed when the first page was read. */
  readonly highWater: string;
  readonly hasMore: boolean;
};

/** What the host's side of a poll and a box share. */
abstract class Managed {
  protected readonly session: Session;
  protected info: CollectionInfo;
  #reading: Promise<CollectionInfo> | undefined;

  constructor(session: Session, info: CollectionInfo) {
    this.session = session;
    this.info = info;
  }

  get id(): string {
    return this.info.id;
  }
  get prompt(): Json {
    return this.info.prompt;
  }
  get target(): Target {
    return this.info.target;
  }
  /** Relay time. */
  get closesAt(): number {
    return this.info.closesAt;
  }
  /** Relay time at which the results are deleted. Null until the collection is closed. */
  get expiresAt(): number | null {
    return this.info.expiresAt;
  }
  /** As of the last result. */
  get closed(): boolean {
    return this.info.status === "closed";
  }

  /** At most one request at a time, however often this is called. */
  protected refresh(): Promise<CollectionInfo> {
    this.#reading ??= this.session.insist({ op: "collection.get", collection: this.id, ifRevision: this.info.revision })
      .then((reply) => this.#learn(reply as CollectionReply))
      .finally(() => void (this.#reading = undefined));
    return this.#reading;
  }

  protected async finish(): Promise<CollectionInfo> {
    return this.#learn((await this.session.insist({ op: "collection.close", collection: this.id })) as CollectionReply);
  }

  /** A slow answer from before the close must not undo it. */
  #learn({ collection }: CollectionReply): CollectionInfo {
    if (collection && collection.revision >= this.info.revision) this.info = collection;
    return this.info;
  }
}

/** One vote per player, counted by the relay. */
export class Poll extends Managed {
  readonly kind = "choice";

  get choices(): readonly string[] {
    return this.info.kind === "choice" ? this.info.choices : [];
  }
  /** Asks the relay. Nothing about a vote is sent to this device otherwise. */
  async results(): Promise<PollResults> {
    return resultsOf(await this.refresh());
  }
  /** Ends voting. Every vote that a player had confirmed is in the results, and no other can follow. */
  async close(): Promise<PollResults> {
    return resultsOf(await this.finish());
  }
}
const resultsOf = ({ counts = {}, total, status }: CollectionInfo): PollResults => ({ counts, total, final: status === "closed" });

/** Free answers, read in pages when the host wants them. */
export class Box extends Managed {
  readonly kind = "payload";
  #page: Promise<AnswerPage> | undefined;

  /** How many answers there are. */
  async count(): Promise<number> {
    return (await this.refresh()).total;
  }

  /** The answers behind a cursor, oldest first. Reading deletes nothing. One page is read at a time. */
  read({ after, until, limit = 50 }: { after?: string | undefined; until?: string | undefined; limit?: number } = {}): Promise<AnswerPage> {
    const before = this.#page?.catch(() => {}) ?? Promise.resolve();
    const page = before.then(async () => {
      const { items, next, highWater, hasMore } = (await this.session.insist({
        op: "collection.read", collection: this.id, limit, ...(after === undefined ? {} : { after }), ...(until === undefined ? {} : { until }),
      })) as Page;
      return { items: items.map(({ id, member, data, at }) => ({ id, memberId: member, data, at })), next, highWater, hasMore };
    });
    this.#page = page;
    return page;
  }

  /** Every page behind a cursor up to what exists now, so this ends even while more answers arrive. */
  async *pages({ after, limit }: { after?: string; limit?: number } = {}): AsyncGenerator<AnswerPage> {
    let page = await this.read({ after, ...(limit === undefined ? {} : { limit }) });
    const { highWater } = page;
    for (;;) {
      if (page.items.length > 0) yield page;
      if (!page.hasMore) return;
      page = await this.read({ after: page.next, until: highWater, ...(limit === undefined ? {} : { limit }) });
    }
  }

  /** Stops accepting answers. Read up to `cursor` to have them all. */
  async close(): Promise<{ total: number; cursor: string }> {
    const { total, cursor } = await this.finish();
    return { total, cursor };
  }
}

export const manage = (session: Session, info: CollectionInfo): Poll | Box => (info.kind === "choice" ? new Poll(session, info) : new Box(session, info));

/** An open question on a player's device. The same object is updated for as long as it is open. */
export class Question {
  readonly id: string;
  readonly #session: Session;
  readonly #nextId: () => string;
  readonly #changed: () => void;
  #offer: OpenCollection;
  #open = true;

  constructor(session: Session, offer: OpenCollection, nextId: () => string, changed: () => void) {
    this.id = offer.id;
    this.#session = session;
    this.#nextId = nextId;
    this.#changed = changed;
    this.#offer = offer;
  }

  get kind(): "choice" | "payload" {
    return this.#offer.kind;
  }
  get prompt(): Json {
    return this.#offer.prompt;
  }
  /** Empty for a box. */
  get choices(): readonly string[] {
    return this.#offer.kind === "choice" ? this.#offer.choices : [];
  }
  /** Relay time. */
  get closesAt(): number {
    return this.#offer.closesAt;
  }
  get open(): boolean {
    return this.#open;
  }
  /** What the relay has accepted from this player, also before a reload. */
  get submitted(): readonly Receipt[] {
    return this.#offer.submitted;
  }
  /** Answers this player may still give. */
  get remaining(): number {
    return this.#open ? (this.#offer.kind === "choice" ? 1 : this.#offer.maxPerMember) - this.submitted.length : 0;
  }

  /**
   * One answer. Resolves once the relay has stored it, and then it counts. If the connection is lost in between, it is
   * sent again and still counts once.
   */
  async submit(data: Json): Promise<Receipt> {
    const { receipt } = (await this.#session.insist({ op: "collection.submit", collection: this.id, submission: this.#nextId(), data })) as Submitted;
    if (!this.submitted.some(({ id }) => id === receipt.id)) this.#offer = { ...this.#offer, submitted: [...this.submitted, receipt] };
    this.#changed();
    return receipt;
  }

  /** For the SDK. */
  static update(question: Question, offer: OpenCollection | undefined): void {
    if (offer) question.#offer = offer;
    question.#open = offer !== undefined;
  }
}
