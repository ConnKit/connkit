import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Window } from "happy-dom";
import { createClient, type HostRoom, type Participant } from "@connkit/sdk";
import type { RunningServer } from "../../../apps/local/src/server.ts";

// React looks for a browser when it is loaded. The relay's client keeps Node's own network.
const window = new Window();
Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
const { act, createElement: h, StrictMode, useEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Connection, useConnection, useHost, useParticipant, useSubscription } = await import("../src/index.ts");
const { startServer } = await import("../../../apps/local/src/server.ts");

type App = { input: { hi: string }; output: { cheer: number }; state: { round: number } };
let server: RunningServer;
before(async () => void (server = await startServer({ port: 0, host: "127.0.0.1" })));
after(() => server.close());
const app = () => createClient<App>({ appId: "quiz", endpoint: `http://127.0.0.1:${server.port}`, store: null });

async function until(done: () => boolean) {
  for (const end = performance.now() + 5_000; !done(); await act(() => sleep(2))) if (performance.now() > end) throw new Error(`Never happened: ${done}`);
}
function mount(t: TestContext) {
  const container = window.document.createElement("div") as unknown as HTMLElement;
  let root = createRoot(container);
  const unmount = () => act(() => root.unmount());
  t.after(unmount);
  return {
    render: (element: Parameters<typeof root.render>[0]) => act(() => root.render(h(StrictMode, null, element))),
    unmount,
    again: () => void (root = createRoot(container)),
    text: () => container.textContent,
  };
}

test("rendering twice, remounting and unmounting neither create a second room nor leave the first", async (t) => {
  const connection = new Connection<HostRoom<App>>();
  t.after(() => connection.end());
  let entered = 0;
  const enter = () => {
    entered++;
    return app().host();
  };
  const Page = () => {
    useEffect(() => void connection.open(enter), []); // StrictMode runs this twice.
    const state = useConnection(connection);
    return state.phase === "open" ? h(Lobby, { room: state.room }) : state.phase;
  };
  const Lobby = ({ room }: { room: HostRoom<App> }) => {
    const { players, connected } = useHost(room);
    return `${connected ? "on" : "off"}: ${players.map(({ id, online, groups }) => `${id}${online ? "" : "?"}${groups.join()}`)}`;
  };
  const view = mount(t);
  await view.render(h(Page));
  assert.equal(view.text(), "opening");
  await until(() => view.text() === "on: ");
  assert.deepEqual([entered, server.relay.stats.rooms], [1, 1]);
  const { room } = connection.state as { room: HostRoom<App> };

  const ada = await app().join(room.code);
  await until(() => view.text() === "on: p1");
  await act(() => room.addToGroup("red", room.players.get("p1")!));
  assert.equal(view.text(), "on: p1red");

  await view.unmount();
  assert.equal(room.connected, true);
  const bob = await app().join(room.code); // Nobody is looking.
  await sleep(20);
  view.again();
  await view.render(h(Page));
  assert.equal(view.text(), "on: p1red,p2");
  assert.equal(entered, 1);
  ada.leave();
  bob.leave();
  await until(() => view.text() === "on: ");
  await act(() => connection.end());
  assert.equal(view.text(), "ended");
});

test("a player's page follows state, questions and receipts, and reports the end", async (t) => {
  const room = await app().host();
  t.after(() => room.close());
  await room.setState({ round: 1 });
  const connection = new Connection<Participant<App>>();
  await connection.open(() => app().join("no"));
  assert.deepEqual([connection.state.phase, (connection.state as any).error.code], ["idle", "NOT_FOUND"]);
  await connection.open(() => Promise.resolve(undefined));
  assert.deepEqual(connection.state, { phase: "idle" });
  await connection.open(() => app().join(room.code));

  const cheers: string[] = [];
  let label = "first";
  let renders = 0;
  const Page = () => {
    const state = useConnection(connection);
    return state.phase === "open" ? h(Play, { player: state.room }) : `${state.phase} ${state.phase === "ended" ? state.error?.code : ""}`;
  };
  const Play = ({ player }: { player: Participant<App> }) => {
    renders++;
    const { state, questions } = useParticipant(player);
    const now = label;
    useSubscription((listener: (n: number) => void) => player.on("cheer", listener), (n) => void cheers.push(`${now} ${n}`), [player]);
    return h("p", null, `round ${state?.round} `, questions.map(({ id, prompt, submitted, remaining }) => h("i", { key: id }, `${prompt} ${submitted.length}/${remaining}`)));
  };
  const view = mount(t);
  await view.render(h(Page));
  assert.equal(view.text(), "round 1 ");
  await act(() => room.setState({ round: 2 }));
  await until(() => view.text() === "round 2 ");
  await act(() => room.createPoll({ prompt: "Which?", choices: ["a", "b"], durationMs: 60_000 }));
  await until(() => view.text() === "round 2 Which? 0/1");
  const { room: player } = connection.state as { room: Participant<App> };
  await act(() => player.questions[0]!.submit("a"));
  assert.equal(view.text(), "round 2 Which? 1/0");

  // Exactly one subscription, with the latest closure.
  room.broadcast("cheer", 1);
  await until(() => cheers.length === 1);
  label = "second";
  await view.render(h(Page));
  room.broadcast("cheer", 2);
  await until(() => cheers.length === 2);
  assert.deepEqual(cheers, ["first 1", "second 2"]);
  const before = renders;
  room.broadcast("cheer", 3);
  await until(() => cheers.length === 3);
  assert.equal(renders, before); // An application event changes nothing by itself.

  await view.unmount();
  room.broadcast("cheer", 4);
  await sleep(20);
  assert.equal(cheers.length, 3);
  view.again();
  await view.render(h(Page));
  room.close();
  await until(() => view.text() === "ended CLOSED");
});
