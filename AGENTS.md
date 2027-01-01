# Instructions for agents

ConnKit connects devices and the apps on them through a relay. Web pages are the first platform, not the only one, so do not define it by them. [README](README.md) says what is where. [docs/specification.md](docs/specification.md) says how it is meant to work.

This repository is public. The managed service is in a private one. Never bring its code, infrastructure, internal names or operations in here, not even in a commit message.

## Keep the documentation current

**A change to public behaviour, the SDK or React API, the protocol, the `connkit` command, a limit, an error or the roadmap updates the documentation site in the same pull request.** The site is [`apps/docs`](apps/docs) and is published as <https://connkit.dev> on every push to `main`.

Use the skill [`connkit-docs-update`](.claude/skills/connkit-docs-update/SKILL.md). If your tool has no skills, read that file. It has the complete table of which source belongs to which page, the style rules and the checks. In short, under `apps/docs/src/content/docs/docs`:

| Source | Pages |
| --- | --- |
| `packages/sdk` | `reference/`, and the matching page in `concepts/` and `guides/` |
| `packages/react` | `reference/react`, `guides/react` |
| `packages/protocol`, `packages/transport` | `protocol/`, `reference/errors` |
| `packages/core`, `packages/store-sqlite` | `concepts/`, `self-hosting/limits`, `self-hosting/restarts` |
| `apps/local` | `self-hosting/`, `quickstart` |
| `examples`, `apps/examples` | `examples`, and the tutorial that quotes the sample |
| `docs/implementation-plan.md`, `docs/specification.md` | `project/roadmap`, `project/status` |

Build and check it with Node 24 or later and pnpm 12:

```sh
pnpm exec turbo run build typecheck test --filter=@connkit/docs # links, code samples, drift
pnpm --filter @connkit/docs dev                                 # http://localhost:4321/docs/
```

`pnpm check` includes this, and so does CI. The checks compare names and numbers, not prose, so read the pages too. If nothing on the site has to change, say so in the pull request.

## Keep the READMEs current

**The same change updates every README that mentions what it changes.** They are short on purpose: say what something is, show the smallest use, and link to the page on <https://connkit.dev/docs/> for the rest. Do not copy reference tables into them.

| README | Update it when |
| --- | --- |
| [`README.md`](README.md) | What ConnKit is, its status, the first commands, its sample, a root script or a folder changes |
| [`packages/sdk`](packages/sdk/README.md), [`packages/react`](packages/react/README.md), [`packages/protocol`](packages/protocol/README.md) | The calls in their samples, or where they run, change. npm shows them, so their links are absolute or stay in the package. |
| [`apps/local`](apps/local/README.md) | An option of `connkit` changes |
| [`apps/docs`](apps/docs/README.md) | The site's commands or structure change |
| [`examples`](examples/README.md) | An example is added, removed or shows something else. Also change `docs/examples` on the site and the sample list in [`apps/examples`](apps/examples), which publishes them. |
| [`.claude/skills`](.claude/skills/README.md) | A skill is added, replaced or removed |

A new package that is published gets a README and a `LICENSE`. `pnpm check` finds broken links in all of them and options missing from `apps/local`.

## Keep the real device checklist current

Update [docs/real-device-checklist.md](docs/real-device-checklist.md) in every pull request. Add a row for anything that depends on a real phone, browser, network or screen. Untick a row whose result a change could affect. **Only the user ticks a row**, after trying it on real devices.

## Before you open a pull request

- Every package has a `license`: `AGPL-3.0-only` for the relay, `Apache-2.0` for the rest, which must not depend on the relay. `pnpm check` verifies it.
- `pnpm check` passes, and `pnpm test:browser` if a page or the SDK changed.
- Record decisions about the protocol in the specification, and milestones in the implementation plan.
- No secrets, room codes or message contents in logs, tests or fixtures.
