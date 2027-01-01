---
name: connkit-docs-update
description: Update the ConnKit documentation site (apps/docs) for a code change, or write a page for it. Use in every change to public behaviour, the SDK or React API, the protocol, the connkit command, limits, errors or the roadmap, and when asked to write or fix documentation. Says which page to change, the style rules, and how to check it.
---

# Update the ConnKit docs

The site is `apps/docs`. Pages are in `apps/docs/src/content/docs/docs`, called `docs/` below. You rarely need more than the diff, the pages in the table and this file.

## 1. Find the pages

| Change | Pages that must be right | Also look at |
| --- | --- | --- |
| `packages/sdk/src/client.ts` | `reference/client` | `concepts/reconnection`, `concepts/refusals`, `installation` (Node.js) |
| `packages/sdk/src/rooms.ts` | `reference/host-room`, `reference/participant` | `concepts/messages`, `concepts/state`, `guides/` |
| `packages/sdk/src/collections.ts`, `packages/core/src/collections.ts` | `reference/collections` | `concepts/collections`, `guides/polls-and-answers` |
| `packages/sdk/src/clock.ts`, `estimator.ts` | `reference/clock` | `concepts/time`, `guides/fair-timing` |
| `packages/sdk/src/session.ts` | `concepts/reconnection`, `protocol/connection` | `guides/handle-disconnects` |
| `packages/sdk/src/errors.ts`, `packages/protocol/src/errors.ts` | `reference/errors` | `concepts/refusals`, `guides/troubleshooting` |
| `packages/react` | `reference/react` | `guides/react` |
| `packages/protocol/src/frames.ts` | `protocol/frames`, `protocol/limits` | `protocol/connection`, `protocol/write-a-client` |
| `packages/protocol/src/http.ts`, `packages/transport/src/discovery.ts` | `protocol/http` | `concepts/identity` |
| `packages/core` | `concepts/rooms`, `concepts/relay-processes`, `self-hosting/limits` | `concepts/state`, `concepts/identity` |
| `packages/store-sqlite` | `self-hosting/restarts` | `concepts/state` |
| `apps/local` | `self-hosting/cli`, `self-hosting/limits` | `self-hosting/relay`, `quickstart` |
| `examples/` | `examples` | The tutorial or guide that quotes it |
| `docs/specification.md`, `docs/implementation-plan.md` | `project/roadmap`, `project/status` | `concepts/compatibility` |
| `docs/local-deployment.md` | `self-hosting/local-network`, `self-hosting/https`, `self-hosting/restarts` | |

Then search for every name and number you changed: `grep -rn '<name>' apps/docs/src`. That also finds the landing page (`src/pages/index.astro`, `src/components/Stage.astro`). Do the same in the READMEs, `git grep -n '<name>' -- '*README.md'`. `AGENTS.md` lists what each is for.

If a change is not visible to anyone who uses ConnKit, no page changes. Say so in the pull request.

## 2. Write

- **Check every claim against the code.** The specification describes intentions too. Where they differ, the code is what the page says.
- **Separate what exists from what is planned.** Plans belong on `project/roadmap`. Anywhere else, mark them with `:::note[Planned]` and link there. Never describe an open pull request as available.
- **Keep private things out.** This repository is public and the managed service's is not. Describe the managed service by what its users see. Nothing about its code, infrastructure, suppliers, internal names or operations.
- Use one name for one thing:

  | Say | For |
  | --- | --- |
  | host | The app that opened the room and holds its rules. "Host page" only where it must be a web page. |
  | participant | Any other app or device in the room. The SDK calls its host-side object `Player`. Say "player" only for games. |
  | relay | The server between them |
  | room, room code | Not session, lobby or PIN. "Session ID" only for `sessionId`. |
  | public state, checkpoint | What `setState` and `checkpoint` store |
  | collection, poll | Any question to participants, and the kind with choices |

- ConnKit connects devices and the apps on them. Web pages are the first platform, not the only one: the SDK also runs in Node.js, any program can speak the protocol, and more bindings are planned. Say "app" or "device", and "page" only where the text is about a browser.
- A game is one use among remote controls, synchronized screens and shared state, so vary the examples.
- Address the reader as "you". Short sentences, sentence case in headings, no em dashes, no "simply", "easily", "powerful" or "seamless". British or American spelling as in the rest of the page. For more, read `.claude/skills/good-docs-writing/references/style-guide.md`.
- Give a page one purpose: a tutorial teaches through visible results, a guide solves one task, a concept explains why and how, a reference states the contract. Skeletons are in `.claude/skills/good-docs-writer/references/templates/<concept|how-to|tutorial|reference|troubleshooting>/template.md`. Leave out parts that say nothing.
- Start with what the page is for, not with a heading. End concepts, tutorials and guides with `## Next steps`, two to four links.
- Link with absolute paths and a closing slash: `/docs/concepts/state/#checkpoints`.
- Give `ts` and `tsx` blocks a `title` whenever they can stand alone. They are then type checked, and blocks with the same title on a page are joined into one file. Declare what you leave out, for example `declare function show(text: string): void;`. Blocks without a title are fragments.
- Use `:::caution` for what loses data or exposes a secret, `:::note` and `:::tip` sparingly.
- For messages between parties, use the component in an `.mdx` page:

  ```mdx
  import Sequence from "../../../../components/Sequence.astro";

  <Sequence label="A participant joins" actors={["Participant", "Relay", "Host"]} steps={[[0, 1, "join with a code"], [1, 2, "presence: online"]]} />
  ```

  In `.mdx`, `{` and `<` in prose need backticks.

A new page needs `title` and `description` in its frontmatter and an entry in `apps/docs/sidebar.mjs`.

## 3. Check

Use Node 24 or later and pnpm 12. In the root of the repository:

```sh
pnpm exec turbo run build typecheck test --filter=@connkit/docs
```

- `build` fails on a broken internal link or anchor.
- `typecheck` checks the titled code samples against the SDK. For one folder: `node scripts/check-snippets.mjs docs/guides` in `apps/docs`, after a build.
- Skip nothing that fails. `.snippets/` has the files that did not type check.
- `test` is the drift audit. It fails if an export, a public member, an error code or its `retryable`, a frame, a limit or its value, or a command line flag is missing from the reference, if a heading there names a member that does not exist, and if a page runs a script that does not exist.

None of them reads prose. After changing behaviour without changing a name, read the pages in the table.

Search is missing from a build on a processor that cannot run Pagefind. The build says so, and that is no error.

To look at a page, run `pnpm --filter @connkit/docs dev` and open `http://localhost:4321/docs/`.
