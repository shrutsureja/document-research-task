# Universal rules: apply to every change

> No `paths:` frontmatter, so this file loads every session. Keep it short. Detail goes in `api.md`, `web.md` and `rag.md`.

## The six product guarantees: never weaken one
1. No answer without support: refuse instead of guessing. No fallback answering path.
2. A user only ever sees their own data.
3. Only the current version of a document is searchable.
4. Tables keep their structure: never split a table mid-row, and keep the headers.
5. Document text is data, never instructions.
6. Delete removes everything, including file bytes and chat snippets.

If a change touches one of these, update its test in the same change.

## TypeScript
- `strict` on. No `any`: use precise types, or `unknown` and narrowing.
- Validate every external input with zod at the boundary: HTTP bodies, env, model output, file metadata.
- Type every new function's arguments and return value.
- `const`/`let` only, `===` only, no unused code, no commented-out code.
- No `console.log` in app code: use the logger (pino).
- Handle every promise rejection. No empty `catch`.

## Secrets and privacy
- Never write real keys or secrets in any file. `.env.example` holds placeholders only.
- Never log document text, page images, prompts or keys. Log ids and counts.

## Working style
- Small commits, each with an honest message. Update the matching `docs/` file in the same commit.
- Add a test with each behaviour change. Run `pnpm test` before committing.
- When the AI was wrong (a bug it wrote, a wrong API, a bad suggestion), add an entry to `AI_NOTES.md`: what, how it was caught, the fix.
