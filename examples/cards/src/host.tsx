import { StrictMode, useMemo, useState, useSyncExternalStore, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { renderSVG } from "uqr";
import type { HostRoom } from "@connkit/sdk";
import { Connection, useConnection, useHost } from "@connkit/react";
import { app, codeOf, describe, TABLE, type Cards } from "./app.ts";
import { Dealer } from "./dealer.ts";
import { nameOf, type Game } from "./game.ts";

const connection = new Connection<HostRoom<Cards>>();
const dealers = new WeakMap<HostRoom<Cards>, Dealer>();
const attach = async (room: HostRoom<Cards>, start: (dealer: Dealer) => Promise<Dealer>) => {
  const dealer = new Dealer(room);
  dealers.set(room, dealer);
  await start(dealer);
  return room;
};
const create = () => connection.open(async () => attach(await app.host(), (dealer) => dealer.begin()));
const adopt = (code: string, credential: string) => connection.open(async () => attach(await app.adopt(code, credential), (dealer) => dealer.restore()));

// After a reload this page goes on where it was. Outside of React, which may render and mount more than once.
void connection.open(async () => {
  const room = await app.resumeHost();
  return room && attach(room, (dealer) => dealer.restore());
});

function Page() {
  const state = useConnection(connection);
  if (state.phase === "opening") return <p id="status" role="status">Connecting…</p>;
  if (state.phase === "open") return <Hosting dealer={dealers.get(state.room)!} />;
  const taken = codeOf(state.error) === "STALE_HOST";
  return (
    <section>
      {taken && <h1>Another device runs this game now</h1>}
      {state.error !== undefined && <p id="status" role="alert">{describe(state.error)}</p>}
      <div className="actions"><button onClick={create}>New game</button></div>
      <TakeOver />
    </section>
  );
}

function TakeOver() {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void adopt(String(data.get("code")), String(data.get("credential")));
  };
  return (
    <form onSubmit={submit}>
      <h2>Take over a running game</h2>
      <p>If the other device is gone, this works about 30 seconds after it was lost.</p>
      <label>Room code <input name="code" required autoComplete="off" autoCapitalize="characters" spellCheck={false} /></label>
      <label>Recovery or transfer code <input name="credential" required autoComplete="off" autoCapitalize="characters" spellCheck={false} /></label>
      <button className="quiet">Take over</button>
    </form>
  );
}

function Hosting({ dealer }: { dealer: Dealer }) {
  const { room } = dealer;
  const { connected, players, status } = useHost(room);
  const read = () => dealer.state;
  const { game, problem } = useSyncExternalStore(dealer.subscribe, read);
  const url = room.joinUrl("join/");
  const qr = useMemo(() => ({ __html: renderSVG(url, { border: 4 }) }), [url]); // Generated markup without user input.
  const message = !connected ? "Connection lost. Reconnecting…" : status === "restoring" ? "Paused. Players are waiting." : game && headline(game);
  return (
    <>
      <section>
        <p>Scan, or enter the code at <span id="link">{url}</span></p>
        <p id="code" aria-label="Room code">{room.code}</p>
        <div id="qr" role="img" aria-label="QR code for the player page" dangerouslySetInnerHTML={qr} />
      </section>
      <section>
        <p id="status" role="status">{message}</p>
        {problem !== undefined && <p role="alert">{describe(problem)}</p>}
        {game ? <Board dealer={dealer} game={game} online={new Set(players.filter(({ online }) => online).map(({ id }) => id))} active={connected && status === "active"} />
          : <Unreadable dealer={dealer} outdated={codeOf(problem) === "INCOMPATIBLE"} />}
        <Recovery dealer={dealer} status={status} />
        <button className="quiet" onClick={() => connection.end()}>End room</button>
      </section>
    </>
  );
}

function headline(game: Game): string {
  if (game.phase === "lobby") return "Waiting for players";
  if (game.phase === "playing") return `Trick ${game.round}: choose a card`;
  const most = Math.max(0, ...game.seats.map(({ score }) => score));
  const winners = game.seats.filter(({ score }) => score === most).map(({ id }) => nameOf(game, id));
  return winners.length === 0 ? "Game over" : `${winners.join(" and ")} ${winners.length > 1 ? "win" : "wins"} with ${most}`;
}

function Board({ dealer, game, online, active }: { dealer: Dealer; game: Game; online: ReadonlySet<string>; active: boolean }) {
  const seated = new Set(game.seats.map(({ id }) => id));
  // This page is on the big screen, so it shows how many cards someone holds, never which.
  return (
    <>
      {game.phase !== "playing" && <button disabled={!active || online.size === 0} onClick={() => void dealer.deal()}>Deal</button>}
      {game.last && (
        <p id="last">{nameOf(game, game.last.winner)} took trick {game.last.round}: {game.last.cards.map(({ id, card }) => `${nameOf(game, id)} ${card}`).join(", ")}</p>
      )}
      <ul id="players">
        {game.seats.map(({ id, score, hand, played }) => (
          <li key={id} className={online.has(id) ? "" : "away"}>
            {nameOf(game, id)}
            <small>{score} won · {hand.length} cards{played !== null && " · played"}</small>
            {game.phase === "playing" && <button className="quiet" onClick={() => void dealer.dismiss(id)} aria-label={`Remove ${nameOf(game, id)} from the ${TABLE}`}>×</button>}
          </li>
        ))}
        {[...online].filter((id) => !seated.has(id)).map((id) => <li key={id}>{nameOf(game, id)}<small>watching</small></li>)}
      </ul>
    </>
  );
}

function Unreadable({ dealer, outdated }: { dealer: Dealer; outdated: boolean }) {
  return (
    <>
      <p>
        {outdated ? "The saved game was made by another version of this page. Take over again with that version, " : "The saved game could not be restored. Reload to try again, "}
        or start over with the same players.
      </p>
      <button onClick={() => void dealer.restart()}>Start over</button>
    </>
  );
}

function Recovery({ dealer, status }: { dealer: Dealer; status: "active" | "restoring" }) {
  const [shown, show] = useState<{ kind: "recovery" | "transfer"; code: string } | { error: unknown }>();
  const get = (kind: "recovery" | "transfer", ask: () => Promise<string>) => ask().then((code) => show({ kind, code }), (error) => show({ error }));
  const moving = shown && "kind" in shown && shown.kind === "transfer";
  return (
    <details>
      <summary>Other devices</summary>
      <p>Do not open this on a screen that players can see. Whoever has a code can run the game and see every hand.</p>
      <div className="actions">
        <button className="quiet" onClick={() => void get("recovery", () => dealer.room.recoveryCode())}>New recovery code</button>
        <button className="quiet" onClick={() => void get("transfer", () => dealer.handOver())}>Move to another device</button>
      </div>
      {shown && ("error" in shown ? <p role="alert">{describe(shown.error)}</p> : (
        <>
          <p id="credential">{shown.code}</p>
          <p>{moving ? "Enter this on the other device within 5 minutes. The game is paused until then."
            : "Write this down. If this device is lost, enter it on another one. Earlier codes no longer work."}</p>
        </>
      ))}
      {moving && status === "restoring" && <button onClick={() => void dealer.room.ready().then(() => show(undefined), (error) => show({ error }))}>Stay on this device</button>}
    </details>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Page /></StrictMode>);
