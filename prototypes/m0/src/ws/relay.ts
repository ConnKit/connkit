import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { ApiError, httpHandler, type Allocation, type Backend } from "../shared/http.ts";
import { LIFECYCLE, type RelayOptions, type RunningRelay } from "../shared/options.ts";
import { errorFrame, MAX_FRAME_BYTES, MAX_QUEUED_BYTES, parseText, type ErrorCode, type Frame, type Role } from "../shared/protocol.ts";
import { Router } from "../shared/router.ts";

type Member = {
  id: string;
  role: Role;
  socket?: WebSocket | undefined;
  /** Newest last. Older secrets stay valid until the client proves it received a welcome. */
  resumes: string[];
  cancelGrace?: (() => void) | undefined;
};
type Session = {
  id: string;
  app: string;
  code: string;
  clockEpoch: string;
  members: Map<string, Member>;
  router: Router;
};
type Ticket = { session: Session; member: Member; cancel: () => void };

const HOST_ID = "host";
const EPOCH = 1;

export async function startWsRelay(options: RelayOptions, port = 0, host = "127.0.0.1"): Promise<RunningRelay> {
  const { clock, ids } = options;
  const heartbeatMs = options.heartbeatMs ?? LIFECYCLE.heartbeatMs;
  const heartbeatMisses = options.heartbeatMisses ?? LIFECYCLE.heartbeatMisses;
  const sessions = new Map<string, Session>();
  const codes = new Map<string, Session>();
  const tickets = new Map<string, Ticket>();

  const codeKey = (app: string, code: string) => `${app}:${code}`;

  const send = (member: Member | undefined, data: string): void => {
    const socket = member?.socket;
    if (!socket || socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount + data.length > MAX_QUEUED_BYTES) return socket.terminate();
    socket.send(data);
  };

  const refuse = (socket: WebSocket, code: ErrorCode): void => {
    socket.send(JSON.stringify(errorFrame(code)));
    socket.close(4000, code);
  };

  function revokeTickets(session: Session, member?: Member): void {
    for (const [ticket, entry] of tickets) {
      if (entry.session === session && (!member || entry.member === member)) {
        entry.cancel();
        tickets.delete(ticket);
      }
    }
  }

  function endSession(session: Session): void {
    sessions.delete(session.id);
    const key = codeKey(session.app, session.code);
    if (codes.get(key) === session) codes.delete(key);
    revokeTickets(session);
    for (const member of session.members.values()) {
      member.cancelGrace?.();
      const socket = member.socket;
      member.socket = undefined;
      if (socket) refuse(socket, "EXPIRED");
    }
  }

  function removeMember(session: Session, member: Member): void {
    if (member.id === HOST_ID) return endSession(session);
    revokeTickets(session, member);
    session.members.delete(member.id);
  }

  function allocate(session: Session, member: Member): Allocation {
    const ticket = ids.next("ticket");
    const cancel = clock.after(LIFECYCLE.ticketMs, () => {
      tickets.delete(ticket);
      // A seat that never connected has no resume secret and no other claim.
      if (member.resumes.length === 0) removeMember(session, member);
    });
    tickets.set(ticket, { session, member, cancel });
    return { sessionId: session.id, code: session.code, relayPath: "/relay", ticket };
  }

  const backend: Backend = {
    async create(app) {
      const id = ids.next("session");
      let code = ids.next("code");
      while (codes.has(codeKey(app, code))) code = ids.next("code");
      const member: Member = { id: HOST_ID, role: "host", resumes: [] };
      const session: Session = {
        id, app, code, clockEpoch: ids.next("clock"),
        members: new Map([[HOST_ID, member]]), router: new Router(HOST_ID, EPOCH, clock),
      };
      sessions.set(id, session);
      codes.set(codeKey(app, code), session);
      return allocate(session, member);
    },
    async join(app, code) {
      const session = codes.get(codeKey(app, code));
      if (!session) throw new ApiError(404, "NOT_FOUND");
      if (!session.members.get(HOST_ID)?.socket) throw new ApiError(409, "HOST_AWAY");
      const member: Member = { id: ids.next("member"), role: "participant", resumes: [] };
      session.members.set(member.id, member);
      return allocate(session, member);
    },
    async resume(sessionId, credential) {
      const session = sessions.get(sessionId);
      if (!session) throw new ApiError(410, "EXPIRED");
      for (const member of session.members.values()) {
        if (member.resumes.includes(credential)) return allocate(session, member);
      }
      throw new ApiError(401, "INVALID_CREDENTIAL");
    },
  };

  function bind(socket: WebSocket, ticketId: string): Ticket | undefined {
    const ticket = tickets.get(ticketId);
    if (!ticket) return undefined;
    const { session, member } = ticket;
    revokeTickets(session, member);

    // Fence first: the replaced socket must not deliver anything after this point.
    const stale = member.socket;
    member.socket = socket;
    stale?.terminate();
    member.cancelGrace?.();
    member.cancelGrace = undefined;
    const resume = ids.next("resume");
    member.resumes.push(resume);
    send(member, JSON.stringify({
      v: 1, op: "welcome", session: session.id, role: member.role, id: member.id, generation: 1,
      epoch: EPOCH, clockEpoch: session.clockEpoch, resume, status: "active",
    }));
    return ticket;
  }

  function dispatch({ session, member }: Ticket, text: string): void {
    if (member.resumes.length > 1) {
      member.resumes.splice(0, member.resumes.length - 1);
      revokeTickets(session, member); // Any issued since the bind came from an older secret.
    }
    const online = (id: string) => {
      const found = session.members.get(id);
      return found && found.socket !== undefined;
    };
    const delivery = session.router.route(member, parseText(text), online);
    const data = JSON.stringify(delivery.frame satisfies Frame);
    if ("to" in delivery) return send(session.members.get(delivery.to), data);
    for (const target of session.members.values()) if (target.role === "participant") send(target, data);
  }

  const http = createServer(httpHandler(backend, options.staticDir));
  const sockets = new WebSocketServer({ server: http, path: "/relay", maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });

  sockets.on("connection", (socket) => {
    let bound: Ticket | undefined;
    let missed = 0;
    let cancelHeartbeat: () => void;
    const beat = () => {
      if (missed++ >= heartbeatMisses) return socket.terminate();
      socket.ping();
      cancelHeartbeat = clock.after(heartbeatMs, beat);
    };
    cancelHeartbeat = clock.after(heartbeatMs, beat);
    const cancelHello = clock.after(LIFECYCLE.helloMs, () => refuse(socket, "INVALID_CREDENTIAL"));

    socket.on("pong", () => void (missed = 0));
    socket.on("error", () => {}); // `close` always follows and owns cleanup.
    socket.on("message", (data, isBinary) => {
      if (bound) {
        if (bound.member.socket !== socket) return;
        if (isBinary) return send(bound.member, JSON.stringify(errorFrame("MALFORMED")));
        return dispatch(bound, data.toString());
      }
      if (socket.readyState !== socket.OPEN) return;
      cancelHello();
      const hello = isBinary ? undefined : parseText(data.toString());
      if (!hello?.ok) return refuse(socket, hello?.code ?? "MALFORMED");
      if (hello.value.op !== "hello") return refuse(socket, "FORBIDDEN");
      bound = bind(socket, hello.value.ticket);
      if (!bound) refuse(socket, "INVALID_CREDENTIAL");
    });
    socket.on("close", () => {
      cancelHello();
      cancelHeartbeat();
      if (!bound || bound.member.socket !== socket) return;
      const { session, member } = bound;
      member.socket = undefined;
      const grace = member.role === "host" ? LIFECYCLE.hostGraceMs : LIFECYCLE.participantGraceMs;
      member.cancelGrace = clock.after(grace, () => removeMember(session, member));
    });
  });

  await new Promise<void>((resolve, reject) => http.once("error", reject).listen(port, host, resolve));
  return {
    port: (http.address() as AddressInfo).port,
    connections: () => sockets.clients.size,
    async close() {
      for (const session of [...sessions.values()]) endSession(session);
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
    },
  };
}
