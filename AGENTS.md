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
| `examples` | `examples`, and the tutorial that quotes it |
| `docs/implementation-plan.md`, `docs/specification.md` | `project/roadmap`, `project/status` |

Build and check it with Node 24 or later and pnpm 12:

```sh
pnpm exec turbo run build typecheck test --filter=@connkit/docs # links, code samples, drift
pnpm --filter @connkit/docs dev                                 # http://localhost:4321/docs/
```

`pnpm check` includes this, and so does CI. The checks compare names and numbers, not prose, so read the pages too. If nothing on the site has to change, say so in the pull request.

## Keep the real device checklist current

Update [docs/real-device-checklist.md](docs/real-device-checklist.md) in every pull request. Add a row for anything that depends on a real phone, browser, network or screen. Untick a row whose result a change could affect. **Only the user ticks a row**, after trying it on real devices.

## Before you open a pull request

- `pnpm check` passes, and `pnpm test:browser` if a page or the SDK changed.
- Record decisions about the protocol in the specification, and milestones in the implementation plan.
- No secrets, room codes or message contents in logs, tests or fixtures.
