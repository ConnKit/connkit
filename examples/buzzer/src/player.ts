import type { Participant } from "@connkit/sdk";
import { app, byId, describe, LATE_MS, type Buzzer } from "./game.ts";

const form = byId<HTMLFormElement>("form");
const code = byId<HTMLInputElement>("code");
const name = byId<HTMLInputElement>("name");
const submit = byId<HTMLButtonElement>("submit");
const buzz = byId<HTMLButtonElement>("buzz");
const status = byId("status");

const link = new URLSearchParams(location.search).get("code") ?? undefined;
code.value = link ?? "";
name.value = remembered();
(code.value ? name : code).focus();

// A phone may have discarded this page while it was in a pocket.
submit.disabled = true;
app.resume(link)
  .then((player) => player && play(player))
  .catch((error) => void (status.textContent = describe(error)))
  .finally(() => void (submit.disabled = false));

form.onsubmit = async (event) => {
  event.preventDefault();
  submit.disabled = true;
  status.textContent = "Joining…";
  try {
    const player = await app.join(code.value);
    remember(name.value);
    play(player);
  } catch (error) {
    status.textContent = describe(error);
  } finally {
    submit.disabled = false;
  }
};

function play(player: Participant<Buzzer>): void {
  let round: string | undefined;
  let pressed: string | undefined;
  let won = false;
  let cancelOpening = () => {};

  /** Nothing to press until the host opens a round, or opens this one again. */
  const wait = (message: string) => {
    cancelOpening();
    round = undefined;
    buzz.disabled = true;
    status.textContent = message;
  };
  const introduce = () => void player.send("name", name.value || "Player");

  introduce();
  form.hidden = true;
  buzz.hidden = false;
  wait(player.hostOnline ? "Get ready" : "Waiting for the host…");

  player.on("open", ({ round: id, at }) => {
    wait("Get ready");
    round = id;
    pressed = undefined;
    won = false;
    cancelOpening = player.clock.at(at, ({ lateMs, synchronized }) => {
      buzz.disabled = false;
      player.send("opened", { round: id, lateMs, synchronized });
      status.textContent = !synchronized ? "Buzz! (Your clock is not in step yet)"
        : lateMs > LATE_MS ? `Buzz! (Opened ${Math.round(lateMs)} ms late here)` : "Buzz!";
    });
  });
  player.on("early", ({ id }) => {
    if (id !== pressed) return;
    buzz.disabled = false;
    status.textContent = "Too early. Try again.";
  });
  player.on("accepted", ({ id }) => {
    if (id === pressed) won = true;
  });
  player.on("result", (result) => {
    if (result.round !== round) return;
    const tied = result.winners.length > 1;
    wait(won ? (tied ? "It is a tie, and you are in it!" : "You were first!")
      : tied ? `Tie: ${result.winners.join(" and ")}` : `${result.winners[0]} was first`);
  });
  player.on("void", () => {
    if (round !== undefined) wait("Round cancelled");
    else if (!won) status.textContent = "Wait for the next round";
  });

  player.onConnection((connection) => {
    // What the host sent in between is gone. It sends the current round again to whoever returns.
    wait(connection === "reconnecting" ? "Reconnecting…" : "Connected again");
    if (connection === "online") introduce();
  });
  player.onHostChange((online) => {
    wait(online ? "Get ready" : "Waiting for the host…");
    if (online) introduce(); // Its page may have been reloaded.
  });
  player.onClose((error) => {
    wait(describe(error));
    buzz.hidden = true;
    form.hidden = false;
  });

  buzz.onclick = () => {
    if (round === undefined) return;
    pressed = player.nextInputId();
    if (player.send("buzz", { round, id: pressed }) !== "SENT") return void (status.textContent = "Not sent. Try again.");
    buzz.disabled = true;
    status.textContent = "Sent";
  };
}

function remembered(): string {
  try {
    return sessionStorage.getItem("buzzer-name") ?? "";
  } catch {
    return "";
  }
}
function remember(value: string): void {
  try {
    sessionStorage.setItem("buzzer-name", value);
  } catch {
    // Storage is blocked. The name is asked for again after a reload.
  }
}
