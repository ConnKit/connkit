import type { Frame } from "../shared/protocol.ts";
import { BaseConnection, DEAD_MS, type Discovery, type Open } from "./connection.ts";

class WsConnection extends BaseConnection {
  #socket: WebSocket | undefined;

  protected connect({ relayUrl, ticket }: Discovery): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(relayUrl);
      this.#socket = socket;
      const timer = setTimeout(() => reject(new Error("timeout")), DEAD_MS);
      socket.onopen = () => socket.send(JSON.stringify({ v: 1, op: "hello", ticket }));
      socket.onmessage = ({ data }) => {
        if (this.#socket !== socket) return;
        const frame: Frame = JSON.parse(data);
        this.receive(frame);
        if (frame.op === "welcome") {
          clearTimeout(timer);
          resolve();
        }
      };
      socket.onclose = () => {
        clearTimeout(timer);
        reject(new Error("closed"));
        if (this.#socket === socket) this.lost();
      };
    });
  }

  protected transmit(op: string, payload: object): void {
    this.#socket?.send(JSON.stringify({ v: 1, op, ...payload }));
  }

  protected drop(): void {
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
  }
}

export const open: Open = (entry) => new WsConnection().open(entry);
