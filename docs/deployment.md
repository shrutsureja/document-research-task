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
./setup.sh
```

The script needs only Docker with Compose v2, in bash 3.2+ on macOS or Linux (it uses no GNU-only flags). It:

1. checks that Docker is installed and running and that `docker compose` (v2) works, with a message saying what to do if not;
2. if there's no `.env`, writes one from `.env.example`: it asks for the chat provider (Anthropic, OpenAI, Gemini) and the embedding provider (OpenAI, Gemini), suggesting Gemini for both, asks only for the keys those choices need (`read -s`, never echoed), generates `SESSION_SECRET` and `POSTGRES_PASSWORD`, and writes the file with mode 600. An existing `.env` is kept unless you answer "n" to "Keep it?" (default keep), or pass `--reconfigure`; the old file is then saved as `.env.backup-<time>` (mode 600);
3. starts Postgres, waits until it's healthy, builds and starts the app, waits for `/api/health`, and prints the URL.

Without a terminal, or with `--chat`/`--embeddings`/`--yes`, it asks nothing: keys come from `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY` in the environment, and with no provider named it picks one from the keys present (Gemini first). `--port N` changes the app's port (`DB_PORT` in the environment changes Postgres's). `./setup.sh --down` stops everything and keeps the data; `--down --wipe` also deletes the database volume, after you type "wipe" (or with `--yes`).

Postgres sets its password only when it creates the volume. So if a volume already exists when `.env` is written, the script keeps the compose default password and says so; `./setup.sh --down --wipe` then `./setup.sh` gives a fresh database with a generated one.

**Manually (or on Windows without WSL2):**

```bash
cp .env.example .env      # add your provider keys and a SESSION_SECRET
docker compose up --build
```

Open http://localhost:8080. The first start runs the migrations.

For development with hot reload: `pnpm dev` starts the API on :8080 (reading `.env` if present) and the Next dev server on :3000, which proxies `/api` to the API, with Postgres from `docker compose up db`. Open http://localhost:3000.

### The image

`Dockerfile` is two stages on `node:22-slim`:
1. **build:** `pnpm install --frozen-lockfile`, `next build` (static export to `apps/web/out`), the API bundled with esbuild to `apps/api/dist` (the shared package is bundled in, npm dependencies stay external, and the SQL migrations are copied next to the bundle), then `pnpm deploy --prod` for the API's production `node_modules`.
2. **runtime:** only those production modules, the API bundle and the web export (`STATIC_DIR=/app/public`), running as the unprivileged `node` user.

Page rendering for layer 2 uses `@napi-rs/canvas`, which installs a prebuilt native binary for the build platform as an npm optional dependency (glibc on `node:22-slim`), so no system packages or fonts are needed: pdfjs's own standard fonts are used.

On startup the app also creates the HNSW index for `EMBEDDING_DIMS` if it's missing, and requeues uploads that a restart interrupted.

Without a `.env`, compose still starts: it uses a local-only `SESSION_SECRET` default and `COOKIE_SECURE=false`, and the app warns that provider keys are missing. Sign-up and login work; AI features return an error until keys are set.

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

Everything is read from env and validated with zod at startup (`apps/api/src/config/`). A missing or invalid value stops the app with a clear message. `.env.example` lists every variable; real values never go in the repo.

**Provider API keys are the one exception:** a missing key for a configured provider doesn't stop the app. It starts, logs a warning naming the provider, and every feature that needs that provider (upload processing, questions) returns a clear error until the key is set. Sign-up, login and the document list still work. This lets the app boot, and its tests run, without keys; it is an error path, never a fallback to another way of answering.

| Variable | Example | Notes |
|---|---|---|
| `DATABASE_URL` | `postgres://app:app@db:5432/app` | |
| `SESSION_SECRET` | 32+ random characters | Signs session cookies. Compose has a local-only default; hosted deploys must set their own. |
| `COOKIE_SECURE` | `true` | Defaults to `true` when `NODE_ENV=production`. Compose sets `false` because it serves plain http on localhost. |
| `SESSION_TTL_DAYS` | `30` | |
| `LLM_PROVIDER` / `LLM_MODEL` | `anthropic` / that provider's default | Or `openai`, `gemini`. With only `GEMINI_API_KEY` set, defaults to `gemini`. `CHAT_PROVIDER` / `CHAT_MODEL` are accepted as aliases (setting both to different values is an error). See [model-providers.md](model-providers.md). |
| `VISION_PROVIDER` / `VISION_MODEL` | The chat provider and model | Used only for table and scan transcription. A different provider gets its own default model. |
| `EMBEDDING_PROVIDER` / `EMBEDDING_MODEL` / `EMBEDDING_DIMS` | `openai` / that provider's default / `1536` | Or `gemini` (`gemini-embedding-2`). Independent of the chat provider. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | | Only the ones for the providers in use |
| `SIMILARITY_CUTOFF` | Per embedding model (`0.2` for `text-embedding-3-small`) | Gate 1's raw cosine cutoff, chosen from the eval sweep ([evals.md](evals.md)). Required for an embedding model without a default |
| `PORT` | `8080` | |
| `LOG_LEVEL` | `info` | pino level |
| `STATIC_DIR` | `/app/public` | Folder of the static web build; set in the Docker image |
