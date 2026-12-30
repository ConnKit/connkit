import { renderSVG } from "uqr";
import type { Player } from "@connkit/sdk";
import { app, byId, describe, LATE_MS, type Buzzer } from "./game.ts";
import { matters, openRound, settled, step, type Round, type RoundEvent, type State, type Trace } from "./round.ts";

/** Time for the announcement to reach every phone before the round opens. */
const LEAD_MS = 500;
const TIMING_MS = 5_000;
const SAVED_ROUNDS = 100;
/** Enough for any real round. Someone flooding the host cannot grow a trace beyond it. */
const SAVED_EVENTS = 2_000;

const status = byId("status");
const note = byId("note");
const openButton = byId<HTMLButtonElement>("open");
const cancelButton = byId<HTMLButtonElement>("cancel");
const saveButton = byId<HTMLButtonElement>("save");
const endButton = byId<HTMLButtonElement>("end");

async function main(): Promise<void> {
  // After a reload this is the same room with the same players. Names and rounds have to be collected again.
  const room = (await app.resumeHost()) ?? (await app.host());
  const names = new Map<string, string>();
  const rtts = new Map<string, number>();
  const opened = new Map<string, { lateMs: number; synchronized: boolean }>();
  const traces: { trace: Trace; status: State["status"]; winners: string[] }[] = [];
  const nonce = crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36);
  let rounds = 0;
  let state: State | undefined;
  /** The current round as it opened, and what happened since. */
  let opening: Round | undefined;
  let events: RoundEvent[] = [];

  const nameOf = (id: string) => names.get(id) ?? `Player ${id.slice(1)}`;
  const playing = () => state !== undefined && !settled(state);

  const showPlayers = () => {
    byId("players").replaceChildren(...[...room.players.values()].map(({ id, online }) => {
      const item = document.createElement("li");
      item.textContent = nameOf(id);
      item.classList.toggle("away", !online);
      const details = document.createElement("small");
      const rtt = rtts.get(id);
      const late = opened.get(id);
      details.textContent = [
        online ? (rtt === undefined ? "measuring" : `round trip ${Math.round(rtt)} ms`) : "reconnecting",
        ...(late ? [late.synchronized ? `opened ${Math.round(late.lateMs)} ms late` : "clock not in step"] : []),
      ].join(" · ");
      item.append(details);
      return item;
    }));
    byId("count").textContent = String(room.players.size);
  };
  const showButtons = () => {
    openButton.disabled = playing() || !room.connected;
    openButton.textContent = rounds === 0 ? "Open round" : "Next round";
    cancelButton.disabled = !playing() || !room.connected;
    saveButton.disabled = traces.length === 0;
  };
  const measure = async () => {
    if (!room.connected) return;
    const timing = await room.timing();
    rtts.clear();
    for (const [id, { rttMs }] of timing) rtts.set(id, rttMs);
    showPlayers();
  };

  /** The only place that changes a round, so that `events` replays to the same decision. */
  const apply = (event: RoundEvent) => {
    if (!state) return;
    const before = state;
    state = step(state, event);
    if (events.length < SAVED_EVENTS || matters(before, event, state)) events.push(event);
    if (state.deadline !== undefined && before.deadline === undefined) {
      // A timer here could not tell whether an earlier press is still on its way. The relay's marker can.
      const { id } = state.round;
      const about = (event: RoundEvent) => void (state?.round.id === id && apply(event)); // Another round may have begun.
      room.mark(state.deadline).then(({ deadline }) => about({ type: "marked", deadline }), () => about({ type: "void", reason: "The connection was lost" }));
    }
    if (settled(state) && !settled(before)) finish(state);
  };
  const finish = ({ round, status: outcome, winners, reason }: State) => {
    const saved = { trace: { round: opening!, events }, status: outcome, winners: winners.map(({ player }) => player) };
    if (traces.push(saved) > SAVED_ROUNDS) traces.shift();
    if (outcome === "void") {
      room.broadcast("void", null); // Not sent while disconnected. `onConnection` repeats it.
      status.textContent = `Round cancelled. ${reason}.`;
    } else {
      for (const { player, id } of winners) room.players.get(player)?.send("accepted", { id });
      const list = winners.map(({ player }) => nameOf(player));
      room.broadcast("result", { round: round.id, winners: list });
      status.textContent = list.length > 1 ? `Tie: ${list.join(" and ")}` : `${list[0]} buzzed first`;
    }
    showButtons();
  };

  /** Brings a new or returning player up to date. */
  const sync = (player: Player<Buzzer>) => {
    if (!state || !playing()) return;
    // Without a frozen round trip a player would compete on other terms, so they wait for the next round.
    if (state.round.policy === "arrival") player.send("open", { round: state.round.id, at: state.round.openAt });
    else player.send("void", null);
  };

  const url = room.joinUrl("join/");
  byId("code").textContent = room.code;
  byId("link").textContent = url;
  byId("qr").innerHTML = renderSVG(url, { border: 4 }); // Generated markup. The code and URL contain no user input.
  status.textContent = "Waiting for players";
  endButton.disabled = false;
  if (room.players.size > 0) room.broadcast("void", null);
  showPlayers();
  showButtons();
  const polling = setInterval(() => void measure().catch(() => {}), TIMING_MS);

  room.onJoin((player) => {
    showPlayers();
    sync(player);
    setTimeout(() => void measure().catch(() => {}), 1_000);
  });
  room.onPresence((player, link) => {
    opened.delete(player.id);
    apply({ type: "reconnected", player: player.id });
    showPlayers();
    if (link === "online") sync(player);
  });
  room.onLeave((player) => {
    names.delete(player.id);
    opened.delete(player.id);
    showPlayers();
  });
  room.on("name", (player, name) => {
    names.set(player.id, name);
    showPlayers();
  });
  room.on("opened", (player, { round, lateMs, synchronized }) => {
    if (round !== state?.round.id) return;
    opened.set(player.id, { lateMs, synchronized });
    showPlayers();
    if (!playing() || (synchronized && lateMs <= LATE_MS)) return;
    note.textContent = synchronized
      ? `The round opened ${Math.round(lateMs)} ms late for ${nameOf(player.id)}. Cancel it if that is unfair.`
      : `The clock of ${nameOf(player.id)} is not in step yet. Cancel the round if that is unfair.`;
  });
  room.on("buzz", (player, { round, id }, { seq, receivedAt }) => {
    apply({ type: "press", player: player.id, round, id, seq, receivedAt });
    if (state?.refused === "early") player.send("early", { id });
  });

  openButton.onclick = async () => {
    openButton.disabled = true;
    try {
      await measure(); // Frozen now, before anyone can press.
      if (playing()) return;
      const online = [...room.players.values()].filter((player) => player.online).map(({ id }) => id);
      const wanted = byId<HTMLInputElement>("compensate").checked ? "compensated" : "arrival";
      const at = room.clock.now() + LEAD_MS;
      state = openRound(`${nonce}-${++rounds}`, at, wanted, online, rtts);
      opening = state.round;
      events = [];
      opened.clear();
      room.broadcast("open", { round: state.round.id, at });
      status.textContent = `Round ${rounds} is open`;
      note.textContent = state.round.policy === wanted ? "" : "Not every phone has been measured yet, so this round goes by arrival.";
      if (!room.clock.status.synchronized) note.textContent = "This computer's clock is not in step yet, so the opening may be off.";
    } catch (error) {
      status.textContent = describe(error);
    } finally {
      showButtons();
    }
  };
  cancelButton.onclick = () => apply({ type: "void", reason: "The host cancelled it" });
  saveButton.onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(traces, null, 1)], { type: "application/json" }));
    link.download = `buzzer-${room.code}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  room.onConnection((connection) => {
    if (connection === "reconnecting") {
      // Presses may be lost from here on, so nobody can win this round fairly.
      status.textContent = "Connection lost. Reconnecting…";
      apply({ type: "void", reason: "The connection was lost" });
    } else {
      if (!playing()) room.broadcast("void", null);
      status.textContent = "Connected again";
      showPlayers();
    }
    showButtons();
  });
  const { epoch } = room.clock.status;
  room.clock.onChange((clock) => {
    if (clock.epoch !== epoch) apply({ type: "void", reason: "The relay restarted its clock" });
  });
  // A round in progress cannot be continued fairly, so nothing is saved, and a reloaded page starts over on purpose.
  if (room.status === "restoring") await room.ready({ restart: true });

  const end = (message: string) => {
    clearInterval(polling);
    for (const button of [openButton, cancelButton, endButton]) button.disabled = true;
    status.textContent = `${message} Reload to start a new room.`;
  };
  room.onClose((error) => end(describe(error)));
  endButton.onclick = () => {
    room.close();
    end("The room has ended.");
  };
}

main().catch((error) => void (status.textContent = describe(error)));
