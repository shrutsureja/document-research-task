# CLAUDE.md

Guidance for Claude Code in this repo. This file is the **map**: keep it short. Detail is one hop away.

## Project

"Chat with your documents": users sign up, upload documents and ask questions, and get answers grounded only in their own current documents, with checked citations. TypeScript throughout: Next.js + Tailwind (static export) and Express, Postgres + pgvector. It works with any AI provider through adapters.

## Commands

```bash
docker compose up --build       # whole app on http://localhost:8080
docker compose up db            # just Postgres, for pnpm dev
pnpm dev                        # API + web with hot reload
pnpm test                       # unit + integration tests (needs db)
pnpm eval                       # eval set against the running app
pnpm lint && pnpm typecheck
```

## Where detail lives

- **What, how and why:** [`docs/`](docs/README.md). Read the matching doc before changing a subsystem:
  - ingestion and tables → `docs/table-extraction.md`
  - answers and citations → `docs/answers-and-citations.md`
  - privacy, versions, delete → `docs/data-lifecycle.md`
  - providers → `docs/model-providers.md`
  - deploy and env → `docs/deployment.md`
  - the why → `docs/decisions.md`
- **Build order:** `PLAN.md`
- **AI mistakes log:** `AI_NOTES.md`. Add an entry whenever the AI (you included) got something wrong and how it was caught.
- **Coding rules:** `.claude/rules/`. `always.md` is imported below. `api.md`, `web.md` and `rag.md` load automatically for matching paths.
- **Hooks:** `.claude/hooks/README.md`

<!-- Universal rules load every session. Do not @-import the path-scoped rule files: they must stay scoped. -->
@.claude/rules/always.md
