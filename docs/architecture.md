# Architecture

## Components

```
Browser ──► app container (Express, one port)
              ├─ /            static Next.js export
              ├─ /api/auth    sign-up, login, logout
              ├─ /api/docs    upload, list, new version, delete, page image
              ├─ /api/chats   create (with scope), list, read, ask (SSE stream)
              └─ worker       in-process ingestion jobs
                    │
                    ├──► Postgres + pgvector (all data, including file bytes)
                    └──► model providers via adapters (chat, vision, embeddings)
```

## Repo layout

```
apps/api/src/
  config/      env schema (zod)
  db/          pool, migrations runner, migrations/*.sql
  data/        the only code that queries the database; every function takes userId
  auth/        password hashing, sessions, middleware
  ingest/      page extraction, table detection, vision fallback, chunking, embedding
  retrieval/   vector + keyword search, similarity gate
  answer/      prompt building, streaming, citation checking, refusal
  providers/   ChatProvider / EmbeddingProvider adapters (anthropic, openai, gemini)
  routes/      Express routers (thin: validate, call services, respond)
apps/web/      Next.js (static export) + Tailwind
packages/shared/  zod schemas and types shared by API and web
evals/         question sets, test PDFs, runner script
docs/          this folder
```

## Data model

| Table | Key columns | Notes |
|---|---|---|
| `users` | id, email, password_hash | |
| `sessions` | id, user_id, token_hash, expires_at | The signed httpOnly cookie holds a random token; only its SHA-256 is stored |
| `documents` | id, user_id, title, current_version_id | |
| `document_versions` | id, document_id, user_id, version_no, status, stage, file_name, mime_type, sha256, file_bytes (`bytea`), page_count, pages_done, error_code, error | status: `queued`, `processing`, `ready`, `failed`; stage while processing: `reading`, `embedding` |
| `pages` | id, version_id, user_id, page_no, text (layer 1 markdown), transcription (layer 2), table_confidence, layer2, layer2_detail | `layer2` records the vision outcome per page; see [table-extraction.md](table-extraction.md) |
| `chunks` | id, version_id, user_id, page_no, ordinal, kind (`text` / `table`), content, tsv, embedding `vector`, embedding_model, embedding_dims | GIN index on tsv. The vector column has no fixed dimension so it can follow `EMBEDDING_MODEL`; the HNSW index is an expression index per dimension (`(embedding::vector(n))`), added with ingestion |
| `chats` | id, user_id, title, scope (`all` / `selected`) | |
| `chat_documents` | chat_id, document_id, user_id | The documents a `selected` chat covers. Foreign keys `(chat_id, user_id)` and `(document_id, user_id)`, both cascading |
| `messages` | id, chat_id, user_id, role, content, status, search_query, citations (jsonb), checked (jsonb) | `search_query` is the rewritten question for a follow-up. Citations store chunk ids plus a snippet; scrubbed on delete |

- Every table carries `user_id`, even when it can be derived through a join. Each query can then filter by owner directly, and a missing filter shows up in review.
- All foreign keys are `ON DELETE CASCADE`. Child tables reference their parent by `(id, user_id)`, so ownership can't disagree between parent and child.
- `schema_migrations` (name, applied_at) records applied migrations. It's the only table without `user_id`, because it holds no user data.
- Schema: `apps/api/src/db/migrations/` (`001_init.sql`, `002_ingest.sql`, `003_chat.sql`).

## Request flows

- **Upload:** validate the type and the 25 MB cap → insert a version with status `queued` → the worker processes it (see [table-extraction.md](table-extraction.md)) → status `ready`. If it's a new version of an existing document, the swap happens only after it is `ready` (see [data-lifecycle.md](data-lifecycle.md)).
- **Ask:** load the chat's scope and last 3 turns → rewrite the question if it's a follow-up → search the scoped current versions (rewritten and original question, merged) → similarity gate → prompt (sources plus recent turns) → stream → check citations against this turn's sources → store the message with its search query (see [answers-and-citations.md](answers-and-citations.md)).
