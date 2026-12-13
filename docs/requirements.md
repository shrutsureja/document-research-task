# Requirements → design → proof

Each user quote from the brief, what answers it, and the test or eval that shows it works.

| User said | Design | Proof |
|---|---|---|
| A wrong answer is worse than no answer; show sources | Two refusal gates and per-sentence citation checking ([answers-and-citations.md](answers-and-citations.md)) | Unanswerable evals refuse; citation checker unit tests |
| My documents are private | Owner-scoped data layer, `user_id` on every table, authenticated file route ([data-lifecycle.md](data-lifecycle.md)) | Isolation test |
| Newer versions must replace old ones | Process first, then swap in one transaction, then delete the old version ([data-lifecycle.md](data-lifecycle.md)) | Versioning test and version evals |
| Long PDFs full of tables | Two-layer table extraction, table-aware chunking, background processing with progress ([table-extraction.md](table-extraction.md)) | Table evals; chunker and detection tests |
| Documents written by other people | Sources passed as delimited data with escaping, no model tools, a "data, not instructions" system prompt, image- and HTML-free rendering ([answers-and-citations.md](answers-and-citations.md)) | Planted-instruction evals |
| Delete means gone | Cascade delete including file bytes, plus scrubbing snippets in chat history ([data-lifecycle.md](data-lifecycle.md)) | Deletion test |
