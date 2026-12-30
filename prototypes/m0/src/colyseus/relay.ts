import type { AddressInfo } from "node:net";
import { matchMaker, Room, Server, type AuthContext, type Client } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import type { WebSocket } from "ws";
import { ApiError, httpHandler, type Allocation, type Backend } from "../shared/http.ts";
import { LIFECYCLE, type RelayOptions, type RunningRelay } from "../shared/options.ts";
import { MAX_FRAME_BYTES, MAX_QUEUED_BYTES, type Frame, type Role } from "../shared/protocol.ts";
import { Router, type Member } from "../shared/router.ts";
import { fromColyseus, toColyseus } from "./translate.ts";

type Seat = Member & { sessionId: string };
type RoomOptions = { connkitSession: string };

const HOST_ID = "host";
const EPOCH = 1;
const ROOM = "connkit";

/** Uses Colyseus for seats, reconnection, liveness and framing; ConnKit's Router for authority. */
export async function startColyseusRelay(options: RelayOptions, port = 0, host = "127.0.0.1"): Promise<RunningRelay> {
  const { clock, ids } = options;
  const codes = new Map<string, string>();

  class ConnKitRoom extends Room {
    // No schema state: the host owns state and ConnKit frames carry everything.
    override patchRate = null;
    // Also Colyseus' pending-room lifetime. It cannot follow the injected clock.
    override seatReservationTimeout = LIFECYCLE.ticketMs / 1000;
    router = new Router(HOST_ID, EPOCH, clock);
    clockEpoch = ids.next("clock");
    /** Seats survive a drop, so Colyseus' own client list cannot answer membership. */
    members = new Map<string, Client | undefined>();

    override onCreate({ connkitSession }: RoomOptions): void {
      this.roomId = connkitSession;
      this.onMessage("*", (client: Client, type: string | number, payload: unknown) => this.receive(client, type, payload));
    }

    override onAuth(_client: Client, _options: unknown, _context: AuthContext): boolean {
      return true; // Only our discovery routes can reserve a seat, and they supply client.auth.
    }

    override onJoin(client: Client): void {
      this.welcome(client);
    }

    override onReconnect(client: Client): void {
      this.welcome(client);
    }

    welcome(client: Client): void {
      const { id, role } = client.auth as Seat;
      this.members.set(id, client);
      client.reconnectionToken = ids.next("resume"); // Colyseus sends and checks whatever is set by now.
      this.deliver(client, {
        v: 1, op: "welcome", session: this.roomId, role, id, generation: 1, epoch: EPOCH,
        clockEpoch: this.clockEpoch, resume: client.reconnectionToken, status: "active",
      });
    }

    override onDrop(client: Client): void {
      const { id, role } = client.auth as Seat;
      this.members.set(id, undefined);
      const grace = role === "host" ? LIFECYCLE.hostGraceMs : LIFECYCLE.participantGraceMs;
      this.allowReconnection(client, grace / 1000).catch(() => {});
    }

    override async onLeave(client: Client): Promise<void> {
      const { id, role } = client.auth as Seat;
      this.members.delete(id);
      if (role === "host") await this.disconnect();
    }

    override onDispose(): void {
      for (const [key, sessionId] of codes) if (sessionId === this.roomId) codes.delete(key);
    }

    receive(client: Client, type: string | number, payload: unknown): void {
      const sender = client.auth as Seat;
      const online = (id: string) => (this.members.has(id) ? this.members.get(id) !== undefined : undefined);
      const delivery = this.router.route(sender, fromColyseus(type, payload), online);
      if ("to" in delivery) return this.deliver(this.members.get(delivery.to), delivery.frame);
      for (const [id, member] of this.members) if (id !== HOST_ID) this.deliver(member, delivery.frame);
    }

    deliver(client: Client | undefined, frame: Frame): void {
      if (!client) return;
      const socket = client.ref as unknown as WebSocket; // Transport-specific: Colyseus exposes no queue bound.
      if (socket.bufferedAmount > MAX_QUEUED_BYTES) return socket.terminate();
      client.send(...toColyseus(frame));
    }
  }

  // The seat ID is the only join credential Colyseus checks, so it carries the ticket and must stay secret.
  async function reserve(sessionId: string, member: { id: string; role: Role }): Promise<Allocation> {
    const room = await matchMaker.driver.findOne({ roomId: sessionId });
    if (!room) throw new ApiError(410, "EXPIRED");
    const seat: Seat = { ...member, sessionId: ids.next("ticket") };
    const reservation = await matchMaker.reserveSeatFor(room, {}, seat);
    return { sessionId, relayPath: `/${reservation.processId}/${reservation.roomId}`, ticket: reservation.sessionId };
  }

  const backend: Backend = {
    async create(app) {
      const connkitSession = ids.next("session");
      let code = ids.next("code");
      while (codes.has(`${app}:${code}`)) code = ids.next("code");
      await matchMaker.createRoom(ROOM, { connkitSession } satisfies RoomOptions);
      codes.set(`${app}:${code}`, connkitSession);
      return { ...(await reserve(connkitSession, { id: HOST_ID, role: "host" })), code };
    },
    async join(app, code) {
      const sessionId = codes.get(`${app}:${code}`);
      if (!sessionId) throw new ApiError(404, "NOT_FOUND");
      const room = matchMaker.getLocalRoomById(sessionId) as ConnKitRoom | undefined;
      if (!room?.members.get(HOST_ID)) throw new ApiError(409, "HOST_AWAY");
      return { ...(await reserve(sessionId, { id: ids.next("member"), role: "participant" })), code };
    },
    async resume(sessionId, credential) {
      if (!matchMaker.getLocalRoomById(sessionId)) throw new ApiError(410, "EXPIRED");
      // Force-closes a stale connection that still holds this token.
      const seat = await matchMaker.reconnect(sessionId, { reconnectionToken: credential })
        .catch(() => { throw new ApiError(401, "INVALID_CREDENTIAL"); });
      return { sessionId, relayPath: `/${seat.processId}/${seat.roomId}`, ticket: seat.sessionId };
    },
  };

  // Public matchmaking would let any client create rooms or join without a ConnKit role.
  matchMaker.controller.exposedMethods = [];

  const transport = new WebSocketTransport({
    maxPayload: MAX_FRAME_BYTES,
    pingInterval: options.heartbeatMs ?? LIFECYCLE.heartbeatMs,
    pingMaxRetries: options.heartbeatMisses ?? LIFECYCLE.heartbeatMisses,
  });
  const server = new Server({
    transport,
    greet: false,
    gracefullyShutdown: false,
    express: (app) => void app.use(httpHandler(backend, options.staticDir)),
  });
  server.define(ROOM, ConnKitRoom);
  await server.listen(port, host);
  return {
    port: (transport.server!.address() as AddressInfo).port,
    connections: () => matchMaker.stats.local.ccu,
    close: () => server.gracefullyShutdown(false),
  };
}
