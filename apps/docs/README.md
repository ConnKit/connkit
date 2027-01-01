# ConnKit website and documentation

The source of [connkit.dev](https://connkit.dev), built with [Astro](https://astro.build) and [Starlight](https://starlight.astro.build). A push to `main` [deploys it](../../.github/workflows/docs.yml) to GitHub Pages.

Run these in the root of the repository:

| Command | Purpose |
| --- | --- |
| `pnpm --filter @connkit/docs dev` | Serve the site at `http://localhost:4321` and reload on changes |
| `pnpm exec turbo run build typecheck --filter=@connkit/docs` | Build it, check every internal link, and type check the code samples |

| Path | Contents |
| --- | --- |
| `src/content/docs/docs` | The documentation, one Markdown file per page |
| `sidebar.mjs` | Navigation. Every page needs an entry. |
| `src/pages`, `src/components` | The landing page and its demo |
| `src/styles/tokens.css` | Brand colours and typefaces |
| `public` | Files served as they are, with redirects from the addresses of the earlier site |

A `ts` or `tsx` block with a `title` is type checked against the SDK as a file. Blocks with the same title on a page belong to one file. Blocks without a title are fragments and are not checked.
