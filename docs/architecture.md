# Architecture

## Components

```
Browser ──► app container (Express, one port)
              ├─ /            static Next.js export
              ├─ /api/auth    sign-up, login, logout
              ├─ /api/docs    upload, list, new version, delete, page image
              ├─ /api/chat    ask a question (SSE stream)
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
| `sessions` | id, user_id, expires_at | httpOnly cookie holds the session id |
| `documents` | id, user_id, title, current_version_id | |
| `document_versions` | id, document_id, user_id, version_no, status, file_bytes (`bytea`), page_count, error | status: `queued`, `processing`, `ready`, `failed` |
| `pages` | id, version_id, user_id, page_no, text, transcription, table_confidence | |
| `chunks` | id, version_id, user_id, page_no, kind (`text` / `table`), content, tsv, embedding `vector(n)`, embedding_model | HNSW index on embedding, GIN index on tsv |
| `chats`, `messages` | id, user_id, …, citations (jsonb) | Citations store chunk ids plus a snippet; scrubbed on delete |

- Every table carries `user_id`, even when it can be derived through a join. Each query can then filter by owner directly, and a missing filter shows up in review.
- All foreign keys are `ON DELETE CASCADE`.

## Request flows

- **Upload:** validate the type and the 25 MB cap → insert a version with status `queued` → the worker processes it (see [table-extraction.md](table-extraction.md)) → status `ready`. If it's a new version of an existing document, the swap happens only after it is `ready` (see [data-lifecycle.md](data-lifecycle.md)).
- **Ask:** search → similarity gate → prompt → stream → check citations → store the message (see [answers-and-citations.md](answers-and-citations.md)).
