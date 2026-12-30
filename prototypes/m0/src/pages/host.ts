import { open } from "#transport";
import { byId, log } from "./dom.ts";

const room = await open({ kind: "host" });
byId("code").textContent = room.code;
byId("link").textContent = "online";
room.onLink((link) => void (byId("link").textContent = link));

let round = 0;
let settled = true;
const seen = new Set<string>();

const button = byId<HTMLButtonElement>("open");
button.disabled = false;
button.onclick = () => {
  round++;
  settled = false;
  room.send({ to: "all", event: "open", data: { round } });
  log("open", { round });
};

room.onFrame((frame) => {
  if (frame.op !== "message" || frame.event !== "buzz") return;
  const from = frame.from as string;
  const { round: pressed, id } = frame.data as { round: number; id: string };
  log("input", { from, round: pressed, id, seq: frame.seq!, receivedAt: frame.receivedAt! });
  if (settled || pressed !== round || seen.has(id)) return;
  seen.add(id);
  settled = true;
  room.send({ to: { member: from }, event: "accepted", data: { id } });
  room.send({ to: "all", event: "result", data: { round, winner: from } });
  log("result", { round, winner: from });
});
