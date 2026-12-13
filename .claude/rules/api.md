---
paths:
  - "apps/api/**"
  - "packages/shared/**"
---

# API rules (Express)

## Layers
- `routes/`: thin. Validate input with zod (schemas from `packages/shared`), call a service, respond. No SQL, no business logic.
- `data/`: **the only code that queries the database.** Every exported function takes `userId: string` as its first argument and filters on it, including joins through pages and chunks. Code outside `data/` never imports the pool.
- `providers/`: the only code that imports an AI vendor SDK. Everything else uses the `ChatProvider` / `EmbeddingProvider` interfaces.

## Database
- Migrations are plain SQL in `db/migrations/NNN_name.sql`, applied in order on startup. Never edit a migration that is already committed; add a new one.
- Every table carries `user_id`. Every foreign key is `ON DELETE CASCADE`.
- Use parameterized queries only. Never build SQL with string concatenation.
- Multi-step writes (version swap, delete) run in one transaction.

## HTTP
- Requests for another user's resource return **404**, never 403, so ids can't be probed.
- Errors go through one error middleware: a stable `{ error: { code, message } }` shape, with no stack traces in responses.
- Session cookie: `httpOnly`, `sameSite=lax`, `secure` in production.
- Uploads: check the type by magic bytes, not the extension. 25 MB cap.

## Config
- All env is read once in `config/` through a zod schema. Nothing else reads `process.env`.
