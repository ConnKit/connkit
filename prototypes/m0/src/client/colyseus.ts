import { Client, type Room } from "@colyseus/sdk";
import type { Frame } from "../shared/protocol.ts";
import { BaseConnection, DEAD_MS, type Discovery, type Open } from "./connection.ts";

/** Official SDK for framing and handshake. Its own reconnect is off: see `faults.ts` for why. */
class ColyseusConnection extends BaseConnection {
  #client = new Client(location.origin);
  #room: Room | undefined;

  protected async connect({ relayUrl, ticket }: Discovery, resume?: string): Promise<void> {
    const [, processId, roomId] = new URL(relayUrl).pathname.split("/") as [string, string, string];
    const attempt = this.#client.consumeSeatReservation({
      name: "connkit", processId, roomId, sessionId: ticket, ...(resume ? { reconnectionToken: resume } : {}),
    });
    let expired = false;
    const room = await Promise.race([
      attempt,
      new Promise<never>((_, reject) => setTimeout(() => {
        expired = true;
        reject(new Error("timeout"));
      }, DEAD_MS)),
    ]);
    // A handshake that finishes after its timeout must not replace a newer socket.
    void attempt.then((late) => void (expired && late.connection.close()), () => {});
    this.#room = room;
    room.reconnection.enabled = false;
    room.reconnection.maxEnqueuedMessages = 0;
    const lost = () => {
      if (this.#room === room) this.lost();
    };
    room.onDrop(lost);
    room.onLeave(lost);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout")), DEAD_MS);
      room.onMessage("*", (op: string | number, payload: object) => {
        if (this.#room !== room) return;
        this.receive({ v: 1, op: String(op), ...payload } as Frame);
        if (op === "welcome") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }

  protected transmit(op: string, payload: object): void {
    this.#room?.send(op, payload);
  }

  protected drop(): void {
    const room = this.#room;
    this.#room = undefined;
    room?.connection.close();
  }
}

export const open: Open = (entry) => new ColyseusConnection().open(entry);
