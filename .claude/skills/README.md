# Skills for agents

`connkit-docs-update` is ours and comes first. The others are copies of third-party skills, unchanged. Read a new version before replacing a copy, scripts included.

| Skill | Source | Use here |
| --- | --- | --- |
| [connkit-docs-update](connkit-docs-update/SKILL.md) | This repository | Update the documentation for a code change |
| [good-docs-writing](good-docs-writing/SKILL.md) | [ComposioHQ/composio](https://github.com/ComposioHQ/composio/tree/master/.agents/skills/good-docs-writing) at 7677240, MIT | Style guide. Its links to other Composio files and skills lead nowhere here. |
| [good-docs-writer](good-docs-writer/SKILL.md) | [alexanderop/good-docs-writer](https://github.com/alexanderop/good-docs-writer) at d68d92e, MIT, with templates of [The Good Docs Project](https://www.thegooddocsproject.dev/), MIT-0 | Page templates in `references/templates`. The skill itself writes blog posts. `tools/sync-templates.sh` downloads new templates, so do not run it without reading what changes. |
| [docs-sync-audit](docs-sync-audit/SKILL.md) | [github/awesome-copilot](https://github.com/github/awesome-copilot/tree/main/skills/docs-sync-audit) at a76e5d4, MIT, without its tests | A read-only audit of a whole area. `docs_drift.py` takes our error codes for environment variables, so ignore its `documented-unused-env` findings. |
