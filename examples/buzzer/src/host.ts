import { renderSVG } from "uqr";
import type { Player } from "@connkit/sdk";
import { app, byId, describe, type Buzzer } from "./game.ts";

const status = byId("status");
const openButton = byId<HTMLButtonElement>("open");

async function main(): Promise<void> {
  const room = await app.host();
  const names = new Map<string, string>();
  let round = 0;
  let open = false;

  const nameOf = (player: Player<Buzzer>) => names.get(player.id) ?? `Player ${player.id.slice(1)}`;
  const showPlayers = () => {
    byId("players").replaceChildren(...[...room.players.values()].map((player) => {
      const item = document.createElement("li");
      item.textContent = nameOf(player);
      return item;
    }));
    byId("count").textContent = String(room.players.size);
  };

  const url = room.joinUrl("join/");
  byId("code").textContent = room.code;
  byId("link").textContent = url;
  byId("qr").innerHTML = renderSVG(url, { border: 4 }); // Generated markup. The code and URL contain no user input.
  status.textContent = "Waiting for players";
  openButton.disabled = false;

  room.onJoin((player) => {
    showPlayers();
    if (open) player.send("open", { round });
  });
  room.onLeave((player) => {
    names.delete(player.id);
    showPlayers();
  });
  room.on("name", (player, name) => {
    names.set(player.id, name);
    showPlayers();
  });

  openButton.onclick = () => {
    round++;
    open = true;
    openButton.disabled = true;
    room.broadcast("open", { round });
    status.textContent = `Round ${round} is open`;
  };

  // The relay delivers inputs in the order it received them, so the first valid one wins.
  room.on("buzz", (player, input) => {
    if (!open || input.round !== round) return;
    open = false;
    openButton.disabled = false;
    openButton.textContent = "Next round";
    const winner = nameOf(player);
    player.send("accepted", { id: input.id });
    room.broadcast("result", { round, winner });
    status.textContent = `${winner} buzzed first`;
  });

  room.onClose((error) => {
    openButton.disabled = true;
    status.textContent = `${describe(error)} Reload to start a new room.`;
  });
}

main().catch((error) => void (status.textContent = describe(error)));
