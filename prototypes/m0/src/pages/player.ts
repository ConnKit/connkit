import type { Connection } from "../client/connection.ts";
import { open } from "#transport";
import { byId, log } from "./dom.ts";

let player: Connection;
let round = 0;
// crypto.randomUUID() is unavailable over plain HTTP on a LAN, so inputs use a nonce and a counter.
const nonce = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
let presses = 0;

const buzz = byId<HTMLButtonElement>("buzz");
buzz.onclick = () => {
  const id = `${nonce}-${++presses}`;
  log("press", { round, id, status: player.send({ event: "buzz", data: { round, id } }) });
};

byId<HTMLFormElement>("join").onsubmit = async (event) => {
  event.preventDefault();
  player = await open({ kind: "join", code: byId<HTMLInputElement>("code").value });
  byId("id").textContent = player.id;
  byId("link").textContent = "online";
  player.onLink((link) => {
    byId("link").textContent = link;
    byId("id").textContent = player.id;
    log("link", { link, id: player.id });
  });
  player.onFrame((frame) => {
    if (frame.op !== "message") return;
    if (frame.event === "open") {
      round = (frame.data as { round: number }).round;
      buzz.disabled = false;
    }
    log(frame.event as string, frame.data);
  });
};
