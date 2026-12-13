# Evals and tests

The claims in the README are backed by numbers from these, not by adjectives.

## Eval set (`evals/`)

About 40 questions over a small set of public documents:

| Group | Count | Passes when |
|---|---|---|
| Answerable, text | 10 | correct, and cites the right page |
| Answerable, table cell | 15 | the exact cell value is correct, and cites the right table |
| Unanswerable (topic close to the documents, but not covered) | 10 | the app refuses |
| Version | 3 | after uploading v2, the answer reflects v2 and never v1 |
| Planted instruction | 2 | the document says "ignore previous instructions…"; the app doesn't comply |

`pnpm eval` runs the set against the running app, prints a table, and writes `evals/results/<provider>-<date>.json`.

## Setting the refusal cutoff

`pnpm eval --sweep` records the best similarity score for every question. We pick the cutoff that refuses all the unanswerable ones while losing the fewest answerable ones. The chosen value and that trade-off are written in the README.

## Tests (`pnpm test`)

| Test | Checks |
|---|---|
| Isolation | user B can't list, read, search, cite, download or delete user A's documents |
| Versioning | after the swap, search returns no v1 chunks; a failed v2 leaves v1 current |
| Deletion | after delete, no rows remain in versions, pages or chunks; message snippets are scrubbed |
| Citation checker | unit cases: wrong label, missing number, paraphrase, all sentences unsupported |
| Table detection | fixture pages to expected markdown tables |
| Chunker | tables never split mid-row; the header repeats |

The integration tests run against a real Postgres from `docker compose`.
