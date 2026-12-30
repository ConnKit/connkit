import { renderSVG } from "uqr";
import type { Player } from "@connkit/sdk";
import { app, byId, describe, type Voting } from "./app.ts";
import { Tally } from "./tally.ts";

const status = byId("status");
const form = byId<HTMLFormElement>("form");
const ask = byId<HTMLButtonElement>("ask");
const closeButton = byId<HTMLButtonElement>("close");
const endButton = byId<HTMLButtonElement>("end");

async function main(): Promise<void> {
  // After a reload this is the same room. The votes were only on this page, so the question has to be asked again.
  const room = (await app.resumeHost()) ?? (await app.host());
  let tally: Tally | undefined;

  const show = () => {
    byId("count").textContent = String([...room.players.values()].filter(({ online }) => online).length);
    form.hidden = tally?.open ?? false;
    byId("question").hidden = !tally;
    if (!tally) return;
    const { ballot, counts, open } = tally;
    const total = counts.reduce((sum, count) => sum + count, 0);
    byId("asked").textContent = ballot.title;
    byId("results").replaceChildren(...ballot.choices.map((choice, index) => {
      const item = document.createElement("li");
      item.textContent = `${choice}: ${counts[index]}`;
      item.style.setProperty("--share", `${total ? (counts[index]! / total) * 100 : 0}%`);
      return item;
    }));
    closeButton.hidden = !open;
    status.textContent = `${open ? "Voting is open" : "Voting is closed"}. ${total} ${total === 1 ? "vote" : "votes"}`;
  };
  /** Each player gets their own copy, with the vote that was counted for them. */
  const send = (player: Player<Voting>) => {
    if (!tally) return;
    if (tally.open) player.send("ballot", { ...tally.ballot, vote: tally.voteOf(player.id) ?? null });
    else player.send("result", { ballot: tally.ballot.id, counts: tally.counts });
  };
  const sendAll = () => {
    for (const player of room.players.values()) send(player);
  };

  const url = room.joinUrl("join/");
  byId("code").textContent = room.code;
  byId("link").textContent = url;
  byId("qr").innerHTML = renderSVG(url, { border: 4 }); // Generated markup. The code and URL contain no user input.
  status.textContent = "Ask the first question";
  ask.disabled = endButton.disabled = false;
  show();

  room.onJoin((player) => {
    send(player);
    show();
  });
  room.onPresence((player, link) => {
    if (link === "online") send(player); // Whether their last vote arrived is something only the host knows.
    show();
  });
  room.onLeave(show);
  room.on("vote", (player, { ballot, choice }) => {
    if (!tally) return;
    tally.cast(player.id, ballot, choice);
    send(player);
    show();
  });
  room.onConnection((connection) => {
    if (connection === "online") {
      sendAll();
      status.textContent = "Connected again";
      show();
    } else status.textContent = "Connection lost. Reconnecting…";
  });

  form.onsubmit = (event) => {
    event.preventDefault();
    const choices = byId<HTMLTextAreaElement>("choices").value.split("\n").map((line) => line.trim().slice(0, 40)).filter(Boolean).slice(0, 12);
    if (choices.length < 2) return void (status.textContent = "Enter at least two choices.");
    // Increases across reloads too, so a vote for an earlier question can never count for this one.
    tally = new Tally({ id: Math.round(room.clock.now()), title: byId<HTMLInputElement>("title").value.trim(), choices });
    sendAll();
    show();
  };
  closeButton.onclick = () => {
    tally!.close();
    sendAll();
    show();
  };
  const end = (message: string) => {
    ask.disabled = closeButton.disabled = endButton.disabled = true;
    status.textContent = `${message} Reload to start a new room.`;
  };
  room.onClose((error) => end(describe(error)));
  endButton.onclick = () => {
    room.close();
    end("The room has ended.");
  };
}

main().catch((error) => void (status.textContent = describe(error)));
