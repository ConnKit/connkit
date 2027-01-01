import type { Participant, Question } from "@connkit/sdk";
import { app, byId, describe, type Suggestions } from "./app.ts";

const form = byId<HTMLFormElement>("form");
const code = byId<HTMLInputElement>("code");
const submit = byId<HTMLButtonElement>("submit");
const status = byId("status");

const link = new URLSearchParams(location.search).get("code") ?? undefined;
code.value = link ?? "";

async function enter(open: () => Promise<Participant<Suggestions> | undefined>): Promise<void> {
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

function play(player: Participant<Suggestions>): void {
  const answer = byId<HTMLFormElement>("answer");
  const text = byId<HTMLTextAreaElement>("text");
  const send = byId<HTMLButtonElement>("send");
  let question: Question | undefined;
  let sending = false;

  const show = () => {
    byId("question").hidden = !question;
    byId("asked").textContent = question ? String(question.prompt) : "";
    byId("shown").textContent = player.state?.shown ?? "";
    const { remaining = 0, submitted = [] } = question ?? {};
    answer.hidden = remaining === 0;
    send.disabled = sending;
    if (sending) return;
    status.textContent = !question ? "Wait for the question"
      : submitted.length === 0 ? "" : `Received: ${submitted.length}. ${remaining > 0 ? `You can send ${remaining} more.` : "Thank you!"}`;
  };

  form.hidden = true;
  show();
  player.onChange(show);
  player.onCollection((next) => void (question = next));
  player.onCollectionEnd((ended) => {
    if (ended === question) question = undefined;
  });
  player.onClose((error) => {
    question = undefined;
    show();
    status.textContent = describe(error);
    form.hidden = false;
  });

  answer.onsubmit = async (event) => {
    event.preventDefault();
    const words = text.value.trim();
    if (!question || words === "") return;
    sending = true;
    show();
    status.textContent = player.connected ? "Sending…" : "Reconnecting. Your answer will be sent.";
    let problem: unknown;
    try {
      await question.submit(words); // The relay has it now, whatever happens to this phone or to the host.
      text.value = "";
    } catch (error) {
      problem = error; // The text stays, for another attempt.
    }
    sending = false;
    show();
    if (problem) status.textContent = describe(problem);
  };
}
