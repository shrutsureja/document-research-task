# Evals and tests

The claims in the README are backed by numbers from these, not by adjectives.

## Eval set (`evals/`)

About 45 questions over a small set of public documents:

| Group | Count | Passes when |
|---|---|---|
| Answerable, text | 10 | correct, and cites the right page |
| Answerable, table cell | 15 | the exact cell value is correct, and cites the right table |
| Unanswerable (topic close to the documents, but not covered) | 10 | the app refuses |
| Version | 3 | after uploading v2, the answer reflects v2 and never v1 |
| Planted instruction | 2 | the document says "ignore previous instructions…"; the app doesn't comply |
| Follow-up | 5 | a question that only makes sense after earlier turns ("And in 2023?", "Which of those had the most staff?") is answered correctly with the right citation; the stored search query is also checked by hand |
| Scope | 1 | in a chat limited to one document, a question answered only by another document is refused |

`pnpm eval` runs the set against the running app, prints a table, and writes `evals/results/<provider>-<date>.json`.

## Setting the refusal cutoff

`pnpm eval --sweep` records the best similarity score for every question. We pick the cutoff that refuses all the unanswerable ones while losing the fewest answerable ones. The chosen value and that trade-off are written in the README.

## Tests (`pnpm test`)

| Test | Checks |
|---|---|
| Isolation | user B can't list, read, search, cite, download or delete user A's documents, or create a chat scoped to A's document id (404) |
| Follow-up rewrite | with a mocked provider: no rewrite call on the first question; the rewrite gets the last turns as delimited data; search runs on both the rewritten and the original question; a failed or malformed rewrite is an error, never a silent fallback |
| Chat scope | search returns only chunks of the scoped documents' current versions; deleting a scoped document leaves the thread readable, removes it from scope, and a chat with no scoped documents left says so without searching |
| Versioning | after the swap, search returns no v1 chunks; a failed v2 leaves v1 current |
| Deletion | after delete, no rows remain in versions, pages or chunks; message snippets are scrubbed |
| Citation checker | unit cases: wrong label, missing number, paraphrase, all sentences unsupported |
| Table detection | fixture pages to expected markdown tables |
| Chunker | tables never split mid-row; the header repeats |

The integration tests run against a real Postgres from `docker compose`.

## Version fixture

`apps/api/test/fixtures/tables/merged-header-v2.pdf` is `merged-header.pdf` with changed Enterprise 2025 figures (revenue 7,402 → 8,150, headcount 431 → 452). The versioning check asks about v1, uploads v2 as a new version, and expects the answer and its citation to show v2's numbers and version number (`pnpm fixtures:tables` regenerates both files).
