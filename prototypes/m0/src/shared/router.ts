import type { Clock } from "./ports.ts";
import { errorFrame, type Checked, type ClientFrame, type Frame, type Role } from "./protocol.ts";

export type Member = { id: string; role: Role };
export type Delivery = { to: string; frame: Frame } | { toParticipants: true; frame: Frame };

/** Transport-free authority checks, sequencing and timestamps. Both prototypes use this file unchanged. */
export class Router {
  readonly hostId: string;
  readonly #epoch: number;
  readonly #clock: Clock;
  #seq = 0;

  constructor(hostId: string, epoch: number, clock: Clock) {
    this.hostId = hostId;
    this.#epoch = epoch;
    this.#clock = clock;
  }

  /** `sender` comes from the socket binding, never from the frame. `isOnline` returns undefined for a non-member. */
  route(sender: Member, checked: Checked<ClientFrame>, isOnline: (id: string) => boolean | undefined): Delivery {
    const receivedAt = this.#clock.now();
    const reject = (code: Parameters<typeof errorFrame>[0], requestId?: string): Delivery =>
      ({ to: sender.id, frame: errorFrame(code, requestId) });

    if (!checked.ok) return reject(checked.code, checked.requestId);
    const frame = checked.value;
    if (frame.op === "ping") {
      return { to: sender.id, frame: { v: 1, op: "pong", t1: frame.t1, t2: receivedAt, t3: this.#clock.now() } };
    }
    if (frame.op === "hello") return reject("FORBIDDEN");

    const message = { v: 1, op: "message", from: sender.id, event: frame.event, data: frame.data, epoch: this.#epoch } as const;
    if (sender.role === "participant") {
      if (frame.to !== undefined) return reject("FORBIDDEN", frame.requestId);
      if (!isOnline(this.hostId)) return reject("HOST_AWAY", frame.requestId);
      return {
        to: this.hostId,
        frame: { ...message, seq: ++this.#seq, receivedAt, estimatedSentAt: null, uncertaintyMs: null },
      };
    }
    if (frame.to === undefined) return reject("MALFORMED", frame.requestId);
    if (frame.to === "all") return { toParticipants: true, frame: { ...message, receivedAt } };
    if (frame.to.member === this.hostId || isOnline(frame.to.member) === undefined) return reject("NOT_FOUND", frame.requestId);
    return { to: frame.to.member, frame: { ...message, receivedAt } };
  }
}
