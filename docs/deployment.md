# Deployment

**Goal:** one command locally, one click hosted, and as few moving parts as possible.

## The shape: one container plus Postgres

| Piece | What it is |
|---|---|
| `app` container | Express serves the API under `/api` **and** the Next.js frontend, built as a static export (`output: "export"`), from the same port |
| `db` | Postgres 17 with pgvector (`pgvector/pgvector:pg17` image locally, any managed Postgres with the `vector` extension hosted) |

That's all. There is no Redis, no queue service, no object storage, no separate frontend host.

## Why it's this simple

| Choice | What it removes |
|---|---|
| **Frontend is a static export served by Express** | A second service, CORS, and cross-site cookie problems. The browser talks to one origin. |
| **Uploaded files are stored in Postgres (`bytea`)**, not on disk or in S3 | Volumes, buckets and their credentials. The container is stateless. Delete is a single transaction, so "delete means gone" covers files too. |
| **Background work runs in-process**, with a status column in Postgres | A queue service. Jobs left mid-processing are picked up again on startup. |
| **Migrations run automatically on startup** (plain SQL files, applied in order, recorded in a table) | A separate migrate step. |

Limits that come from this, and are fine for this scope:
- **Uploads are capped at 25 MB per file.** Large files in Postgres make backups heavier, which is acceptable here.
- **One app instance.** The in-process worker doesn't coordinate across instances. That's a documented scale limit, not a bug.

## Run locally

```bash
cp .env.example .env      # add your model provider keys
docker compose up --build
```

Open http://localhost:8080. The first start runs the migrations.

For development with hot reload: `pnpm dev` starts the API and the Next dev server, which proxies `/api` to the API, with Postgres from `docker compose up db`.

## Hosted (Render)

`render.yaml` is a Render Blueprint that creates:
- one **web service** built from the `Dockerfile`
- one **Postgres** database, with the `vector` extension enabled by the first migration

Steps:
1. Click "New → Blueprint" on Render and pick this repo.
2. Fill in the secret env vars the blueprint asks for (provider keys, `SESSION_SECRET`).
3. Deploy.

Any host that runs a Dockerfile next to Postgres with pgvector works the same way (Railway, Fly.io, a VM with `docker compose`).

## Environment variables

Everything is read from env and validated with zod at startup. A missing or invalid value stops the app with a clear message. `.env.example` lists every variable; real values never go in the repo.

| Variable | Example | Notes |
|---|---|---|
| `DATABASE_URL` | `postgres://app:app@db:5432/app` | |
| `SESSION_SECRET` | 32+ random bytes | Signs session cookies |
| `LLM_PROVIDER` / `LLM_MODEL` | `anthropic` / `claude-opus-5-5` | Or `openai`, `gemini`. See [model-providers.md](model-providers.md). |
| `VISION_PROVIDER` / `VISION_MODEL` | Defaults to the `LLM_*` values | Used only for table and scan transcription |
| `EMBEDDING_PROVIDER` / `EMBEDDING_MODEL` | `openai` / `text-embedding-3-small` | |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | | Only the ones for the providers in use |
| `PORT` | `8080` | |
