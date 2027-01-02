import { JournalStore, MemoryStore, Relay, type Clock, type Ids, type Limits, type RelaySocket, type Store } from "@connkit/core";
import { FakeClock, FakeDatabase, sequentialIds } from "@connkit/core/testing";
import { HOST_RELAY_PATH } from "@connkit/protocol";
import { discover, roomOf, route, type Answer, type Route } from "@connkit/transport";
import { createClientOn, type Client, type ClientOptions } from "../../packages/sdk/src/client.ts";
import type { Platform } from "../../packages/sdk/src/platform.ts";
import type { AppEvents } from "../../packages/sdk/src/rooms.ts";

export type { Answer, Box, Poll, Question } from "../../packages/sdk/src/collections.ts";
export type { HostRoom, Participant, Player } from "../../packages/sdk/src/rooms.ts";

/** One-way delays in milliseconds. Jitter is added evenly between zero and its value, per frame. */
export type Path = { up: number; down: number; jitter?: number };

/** Repeatable numbers from 0 up to 1. */
export function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The real SDK and the real relay on simulated clocks and links. The same seed always gives the same run. */
export class Network {
  readonly clock = new FakeClock(1_000);
  readonly random: () => number;
  /** What stands between devices and the relay's HTTP side: a relay of another version, or a server that routes requests. */
  front: (target: Route, body: string, relay: (body: string) => Answer) => Answer = (_, body, relay) => relay(body);
  readonly #limits: Partial<Limits>;
  readonly #sockets: number;
  readonly #ids: Ids = sequentialIds();
  /** Either outlives the relay process, as a disk does. The whole suite runs with each of the two. */
  readonly #disk = process.env.CONNKIT_STORE === "database" ? undefined : new MemoryStore();
  readonly #database = new FakeDatabase();
  readonly #devices: Device[] = [];
  #process: { relay: Relay; store: Store; crash: () => void } | undefined;

  constructor(options: { seed?: number; limits?: Partial<Limits>; /** That the relay can have, as a real one counts them. */ sockets?: number } = {}) {
    this.random = random(options.seed ?? 1);
    this.#limits = options.limits ?? {};
    this.#sockets = options.sockets ?? Infinity;
    this.boot();
  }

  get relay(): Relay {
    if (!this.#process) throw new Error("The relay is not running");
    return this.#process.relay;
  }
  get store(): Store {
    return this.#process!.store;
  }
  /** Whether the relay could not give a socket to everyone who has a ticket and one more. */
  get full(): boolean {
    const { stats, metrics } = this.relay;
    return metrics.timing.sockets + stats.strangers + stats.tickets >= this.#sockets;
  }
  get running(): boolean {
    return this.#process !== undefined;
  }

  /** The relay process dies without a word. The operating system closes its sockets. */
  crash(): void {
    this.#process?.crash();
    this.#process = undefined;
    for (const device of this.#devices) device.sever();
  }
  /** A new process, whose monotonic clock starts anew. */
  boot(): void {
    const { clock } = this;
    const started = clock.now() - 1_000;
    let alive = true;
    const own: Clock = { now: () => clock.now() - started, wall: () => clock.wall(), after: (ms, fn) => clock.after(ms, () => void (alive && fn())) };
    // Commits already sent are carried out even if the process dies. Some fail, and some only seem to.
    const wires: Clock = { now: own.now, wall: own.wall, after: (ms, fn) => clock.after(ms, fn) };
    const fate = () => ((dice) => (dice < 0.03 ? "fails" : dice < 0.06 ? "lost-answer" : "works"))(this.random());
    const store = this.#disk ?? new JournalStore({ clock: own, loaded: this.#database.load(), backend: this.#database.backend(wires, () => this.random(), fate) });
    this.#process = { relay: new Relay({ clock: own, ids: this.#ids, store, limits: this.#limits }), store, crash: () => void (alive = false) };
  }

  device(path: Path, clock: { offset?: number; drift?: number } = {}): Device {
    const device = new Device(this, path, clock.offset ?? this.random() * 1e6, clock.drift ?? 0);
    this.#devices.push(device);
    return device;
  }

  /** Lets time pass, with promises settling between timers as they would in a browser. */
  async run(ms: number): Promise<void> {
    const end = this.clock.now() + ms;
    for (;;) {
      await new Promise(setImmediate);
      const { next } = this.clock;
      if (next === undefined || next > end) break;
      this.clock.advanceTo(next);
    }
    this.clock.advanceTo(end);
    await new Promise(setImmediate);
  }

  /** Runs until the promise settles. */
  async until<T>(promise: Promise<T>, limitMs = 60_000): Promise<T> {
    let settled = false;
    const done = () => void (settled = true);
    promise.then(done, done);
    for (const end = this.clock.now() + limitMs; !settled; await this.run(1)) if (this.clock.now() > end) throw new Error("Still pending");
    return promise;
  }
}

type State = "up" | "stalled" | "cut";

/** One browser tab with its own clock and its own link to the relay. */
export class Device {
  path: Path;
  /** Frames this device wrote to a socket, whether or not they arrived. */
  readonly sent: any[] = [];
  /** Frames the page received. */
  readonly received: any[] = [];
  /** Loses this many answers to HTTP requests that the relay did handle. */
  loseAnswers = 0;
  readonly #network: Network;
  readonly #offset: number;
  readonly #drift: number;
  readonly #links = new Set<Link>();
  readonly #wake = new Set<(reason: "foreground" | "network") => void>();
  readonly #stored = new Map<string, string>();
  #state: State = "up";
  #asleep: { at: number; stops: boolean; due: (() => void)[] } | undefined;
  #slept = 0;
  /** Increases on a page reload, after which nothing of the old page runs. */
  #page = 0;

  constructor(network: Network, path: Path, offset: number, drift: number) {
    this.#network = network;
    this.path = path;
    this.#offset = offset;
    this.#drift = drift;
  }

  now(): number {
    const world = this.#asleep?.stops ? this.#asleep.at : this.#network.clock.now();
    return this.#offset + (world - this.#slept) * (1 + this.#drift);
  }

  client<A extends AppEvents>(options: Partial<ClientOptions<A>> = {}): Client<A> {
    return createClientOn<A>(this.#platform(), { appId: "test", endpoint: "http://relay.test", ...options });
  }

  /** Everything written is held back and arrives late, on connections that survive. */
  stall(): void {
    this.#state = "stalled";
  }

  /** Everything is lost in silence. Neither side notices by itself. */
  cut(): void {
    this.#state = "cut";
    for (const link of this.#links) link.dead = true;
  }

  restore(): void {
    this.#state = "up";
    for (const link of this.#links) link.release();
  }

  /** The operating system closes the sockets, and the device knows. */
  sever(): void {
    for (const link of [...this.#links]) link.sever();
  }

  announce(reason: "foreground" | "network"): void {
    for (const listener of [...this.#wake]) listener(reason);
  }

  /** The page is frozen. Whether its monotonic clock goes on depends on the platform. */
  sleep(clock: "stops" | "continues"): void {
    this.#asleep ??= { at: this.#network.clock.now(), stops: clock === "stops", due: [] };
  }

  wake(): void {
    if (!this.#asleep) return;
    const { at, stops, due } = this.#asleep;
    this.#asleep = undefined;
    if (stops) this.#slept += this.#network.clock.now() - at;
    for (const run of due) run();
    this.announce("foreground");
  }

  /** The page goes away with its sockets and memory. What it stored stays. */
  reload(): void {
    this.#page++;
    this.#wake.clear();
    for (const link of this.#links) link.onclose = null;
    this.sever();
  }

  /** Runs now, or when the device wakes up. Never after a reload. */
  #local(run: () => void): () => void {
    const page = this.#page;
    return () => {
      if (page !== this.#page) return;
      if (this.#asleep) this.#asleep.due.push(this.#local(run));
      else run();
    };
  }

  /** A timer on the local clock. */
  #after(ms: number, fn: () => void): () => void {
    const due = this.now() + ms;
    let cancel = () => {};
    let cancelled = false;
    const arm = () => {
      cancel = this.#network.clock.after(Math.max(0, due - this.now()) / (1 + this.#drift), this.#local(() => {
        if (cancelled) return;
        if (due - this.now() > 1e-6) arm(); // The clock stood still for a while.
        else fn();
      }));
    };
    arm();
    return () => {
      cancelled = true;
      cancel();
    };
  }

  #delay(direction: "up" | "down"): number {
    return this.path[direction] + this.#network.random() * (this.path.jitter ?? 0);
  }

  get state(): State {
    return this.#state;
  }

  #platform(): Platform {
    const network = this.#network;
    const { clock } = network;
    const device = this;
    return {
      now: () => this.now(),
      wall: () => clock.now(),
      after: (ms, fn) => this.#after(ms, fn),
      random: this.#network.random,
      onWake: (listener) => {
        this.#wake.add(listener);
        return () => void this.#wake.delete(listener);
      },
      store: {
        getItem: (key) => this.#stored.get(key) ?? null,
        setItem: (key, value) => void this.#stored.set(key, value),
        removeItem: (key) => void this.#stored.delete(key),
      },
      post: (url, body, timeoutMs) => new Promise((resolve, reject) => {
        const page = this.#page; // One that is gone must not go on because of an answer to its last request.
        const cancel = this.#after(timeoutMs, () => reject(new Error("timeout")));
        clock.after(this.#delay("up"), () => {
          if (this.#state !== "up") return;
          if (!network.running) return void (page === this.#page && reject(new Error("connection refused")));
          const target = route(url.pathname)!;
          const room = roomOf(network.relay, target, body);
          const { status, body: answer } = network.front(target, body, (text) => discover(network.relay, target, text, network.full));
          const reply = () => void clock.after(this.#delay("down"), this.#local(() => {
            if (page !== this.#page || this.#state !== "up" || (this.loseAnswers > 0 && this.loseAnswers--)) return;
            cancel();
            resolve({ ok: status === 200, text: JSON.stringify(answer) });
          }));
          if (room === undefined) reply();
          else network.store.settled(room, reply);
        });
      }),
      socket: (url) => {
        const link = new Link(network, new URL(url).pathname === HOST_RELAY_PATH, {
          state: () => this.#state,
          travel: (direction, run) => clock.after(this.#delay(direction), direction === "down" ? this.#local(run) : run),
          reach: (run) => void clock.after(this.#delay("down"), run),
          sent: (text) => void device.sent.push(JSON.parse(text)),
          received: (text) => void device.received.push(JSON.parse(text)),
          gone: () => void this.#links.delete(link),
        });
        this.#links.add(link);
        return link as unknown as WebSocket;
      },
    };
  }
}

type Wire = {
  state(): State;
  travel(direction: "up" | "down", run: () => void): void;
  /** Gets something to the device without needing the page. */
  reach(run: () => void): void;
  sent(text: string): void;
  received(text: string): void;
  gone(): void;
};

/** A browser WebSocket at one end and a relay socket at the other. Order is kept in each direction, as TCP does. */
class Link {
  readyState = 0;
  bufferedAmount = 0;
  dead = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  readonly #wire: Wire;
  readonly #queues = { up: [] as Arrival[], down: [] as Arrival[] };
  readonly #held: (() => void)[] = [];
  #peer: RelaySocket | undefined;

  constructor(network: Network, host: boolean, wire: Wire) {
    this.#wire = wire;
    this.dead = wire.state() === "cut";
    this.#carry("up", () => {
      if (!network.running) return this.#carry("down", () => this.#close(1006, ""));
      const { relay } = network;
      const peer = relay.connect({
        send: (text) => {
          this.#carry("down", () => {
            if (this.readyState !== 1) return;
            this.#wire.received(text);
            this.onmessage?.({ data: text });
          });
          return true;
        },
        ping: (id) => this.#echo(id),
        close: (code, reason) => this.#carry("down", () => this.#close(code, reason)),
        abort: () => {
          this.#carry("down", () => this.#close(1006, ""));
          network.clock.after(0, () => this.#peer?.closed());
        },
      }, host ? { host: true } : undefined);
      // A process that has died hears nothing more, or it would go on writing to the store.
      const alive = () => network.running && network.relay === relay;
      this.#peer = peer && {
        receive: (text) => void (alive() && peer.receive(text)),
        received: (bytes) => (alive() ? peer.received(bytes) : 0),
        pong: (id) => void (alive() && peer.pong(id)),
        closed: () => void (alive() && peer.closed()),
      };
      if (this.#peer) this.#carry("down", () => {
        this.readyState = 1;
        this.onopen?.();
      });
      else this.#carry("down", () => this.#close(1013, "FULL"));
    });
  }

  send(text: string): void {
    this.#wire.sent(text);
    this.#carry("up", () => this.#peer?.receive(text));
  }

  close(): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.#carry("up", () => this.#peer?.closed());
    this.#wire.gone();
  }

  sever(): void {
    if (!this.dead) this.#carry("up", () => this.#peer?.closed());
    this.#close(1006, "");
  }

  release(): void {
    if (!this.dead) for (const go of this.#held.splice(0)) go();
  }

  /** Answered by the network stack. The page need not be running. */
  #echo(id: string): void {
    this.#wire.reach(() => this.#carry("up", () => this.#peer?.pong(id)));
  }

  #close(code: number, reason: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
    this.#wire.gone();
  }

  #carry(direction: "up" | "down", run: () => void): void {
    if (this.dead) return;
    if (this.#wire.state() === "stalled") return void this.#held.push(() => this.#carry(direction, run));
    const queue = this.#queues[direction];
    const arrival: Arrival = [run];
    queue.push(arrival);
    this.#wire.travel(direction, () => this.#arrive(queue, arrival));
  }

  /** A frame that overtook the one before it waits for that one. */
  #arrive(queue: Arrival[], arrival: Arrival): void {
    if (this.dead) return;
    const index = queue.indexOf(arrival);
    queue.splice(index, 1);
    if (index > 0) queue[index - 1]!.push(...arrival);
    else for (const run of arrival) run();
  }
}

type Arrival = (() => void)[];
