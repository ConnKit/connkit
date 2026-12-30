import type { Participant } from "@connkit/sdk";
import { app, byId, describe, type Buzzer } from "./game.ts";

const form = byId<HTMLFormElement>("form");
const code = byId<HTMLInputElement>("code");
const name = byId<HTMLInputElement>("name");
const submit = byId<HTMLButtonElement>("submit");
const buzz = byId<HTMLButtonElement>("buzz");
const status = byId("status");

code.value = new URLSearchParams(location.search).get("code") ?? "";
(code.value ? name : code).focus();

form.onsubmit = async (event) => {
  event.preventDefault();
  submit.disabled = true;
  status.textContent = "Joining…";
  try {
    play(await app.join(code.value));
  } catch (error) {
    status.textContent = describe(error);
  } finally {
    submit.disabled = false;
  }
};

function play(player: Participant<Buzzer>): void {
  let round = 0;
  let pressed: string | undefined;

  player.send("name", name.value);
  form.hidden = true;
  buzz.hidden = false;
  buzz.disabled = true;
  status.textContent = "Get ready";

  player.on("open", (opened) => {
    round = opened.round;
    pressed = undefined;
    buzz.disabled = false;
    status.textContent = "Buzz!";
  });
  player.on("accepted", ({ id }) => {
    if (id === pressed) status.textContent = "You were first!";
  });
  player.on("result", (result) => {
    if (result.round !== round) return;
    buzz.disabled = true;
    if (status.textContent !== "You were first!") status.textContent = `${result.winner} was first`;
  });
  player.onClose((error) => {
    buzz.hidden = true;
    form.hidden = false;
    status.textContent = describe(error);
  });

  buzz.onclick = () => {
    pressed = player.nextInputId();
    if (player.send("buzz", { round, id: pressed }) !== "SENT") return void (status.textContent = "Not sent. Try again.");
    buzz.disabled = true;
    status.textContent = "Sent";
  };
}
