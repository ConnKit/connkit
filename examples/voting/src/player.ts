import type { Participant, Question } from "@connkit/sdk";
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
  status.textContent = "Joining…"; // For a while, if the host or the relay is away.
  void enter(() => app.join(code.value));
};
void enter(() => app.resume(link));

function play(player: Participant<Voting>): void {
  let question: Question | undefined;
  /** Voting is over and the host has not published the result yet, so what it published last is about another question. */
  let counting = false;

  const show = () => {
    const [vote] = question?.submitted ?? [];
    byId("asked").textContent = question ? String(question.prompt) : "";
    byId("question").hidden = !question;
    byId("choices").replaceChildren(...(question?.choices ?? []).map((choice) => {
      const button = document.createElement("button");
      button.textContent = choice;
      button.disabled = vote !== undefined;
      button.setAttribute("aria-pressed", String(vote?.choice === choice));
      button.onclick = () => void submit(question!, choice);
      return button;
    }));
    const { state } = player;
    status.textContent = vote ? `Your vote: ${vote.choice}` : question ? "Choose one"
      : counting ? "Voting is closed. Wait for the result" : state ? `${state.title} ${state.results.map(([choice, votes]) => `${choice}: ${votes}`).join(", ")}` : "Wait for the question";
  };
  const submit = async (to: Question, choice: string) => {
    for (const button of byId("choices").querySelectorAll("button")) button.disabled = true;
    status.textContent = player.connected ? "Sending…" : "Reconnecting. Your vote will be sent.";
    try {
      await to.submit(choice); // Counted now, whatever happens to this phone or to the host.
      if (to === question) show();
    } catch (error) {
      if (to !== question) return; // It closed first, which the page already shows.
      show();
      status.textContent = describe(error);
    }
  };

  form.hidden = true;
  show();
  player.onCollection((next) => {
    question = next;
    counting = false;
    show();
  });
  player.onCollectionEnd((ended) => {
    if (ended !== question) return;
    question = undefined;
    counting = true;
    show();
  });
  player.onState(() => {
    counting = false;
    show();
  });
  player.onClose((error) => {
    question = undefined;
    show();
    status.textContent = describe(error);
    form.hidden = false;
  });
}
