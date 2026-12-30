import type { Participant } from "@connkit/sdk";
import { app, byId, describe, type Voting } from "./app.ts";

const form = byId<HTMLFormElement>("form");
const code = byId<HTMLInputElement>("code");
const submit = byId<HTMLButtonElement>("submit");
const status = byId("status");

const link = new URLSearchParams(location.search).get("code") ?? undefined;
code.value = link ?? "";

async function enter(open: () => Promise<Participant<Voting> | undefined>): Promise<void> {
  submit.disabled = true;
  try {
    const player = await open();
    if (player) play(player);
  } catch (error) {
    status.textContent = describe(error);
  } finally {
    submit.disabled = false;
  }
}
form.onsubmit = (event) => {
  event.preventDefault();
  void enter(() => app.join(code.value));
};
void enter(() => app.resume(link));

function play(player: Participant<Voting>): void {
  let ballot: Voting["output"]["ballot"] | undefined;

  const show = (message: string) => {
    byId("asked").textContent = ballot?.title ?? "";
    byId("question").hidden = !ballot;
    byId("choices").replaceChildren(...(ballot?.choices ?? []).map((choice, index) => {
      const button = document.createElement("button");
      button.textContent = choice;
      button.disabled = ballot!.vote !== null;
      button.setAttribute("aria-pressed", String(ballot!.vote === index));
      button.onclick = () => {
        if (player.send("vote", { ballot: ballot!.id, choice: index }) !== "SENT") return void (status.textContent = "Not sent. Try again.");
        status.textContent = "Sending…"; // The host answers with the vote it counted.
        for (const other of byId("choices").querySelectorAll("button")) other.disabled = true;
      };
      return button;
    }));
    status.textContent = message;
  };

  form.hidden = true;
  show(player.hostOnline ? "Wait for the question" : "Waiting for the host…");
  player.on("ballot", (next) => {
    ballot = next;
    show(next.vote === null ? "Choose one" : `Your vote: ${next.choices[next.vote]}`);
  });
  player.on("result", ({ ballot: id, counts }) => {
    if (ballot?.id !== id) return show("Wait for the question");
    const { choices } = ballot;
    ballot = undefined;
    show(choices.map((choice, index) => `${choice}: ${counts[index]}`).join(", "));
  });
  // The host sends the current question again, with the vote it knows of, so forget what this page believed.
  const restart = (message: string) => {
    ballot = undefined;
    show(message);
  };
  player.onConnection((state) => restart(state === "online" ? "Connected again" : "Reconnecting…"));
  player.onHostChange((online) => restart(online ? "Wait for the question" : "Waiting for the host…"));
  player.onClose((error) => {
    restart(describe(error));
    form.hidden = false;
  });
}
