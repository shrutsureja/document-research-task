# Decisions and trade-offs

Each entry: what we chose, what we didn't, and why. New decisions are added at the bottom.

### 1. Grounding is checked on the server, not trusted from the model
- **Chose:** sentence-level citation labels, verified against the sources we sent, including an exact check for numbers. Two refusal gates.
- **Didn't choose:** trusting the model's citations, or a vendor's own citation feature.
- **Why:** it works on every provider, and it catches the most damaging error in table questions, a wrong number.
- **Cost:** some correct paraphrases get flagged.

### 2. Provider-agnostic adapters
- **Chose:** a small interface for chat, vision and embeddings, and the provider in env.
- **Didn't choose:** building on one vendor's special features.
- **Why:** reviewers can run it with whichever key they have, and the grounding logic stays ours.

### 3. Two-layer table extraction
- **Chose:** deterministic layout detection first, vision transcription only for weak pages, with the vision output validated against the text layer.
- **Didn't choose:** plain text extraction (tables come out as jumbled lines), or vision on every page (cost and made-up cells).
- **Why:** accurate where it's cheap, and checked where it's expensive.

### 4. One Postgres for everything, including file bytes
- **Chose:** Postgres + pgvector for users, chunks, vectors and the files themselves.
- **Didn't choose:** a separate vector database, or S3 or disk for files.
- **Why:** one store makes deletion a single transaction, and makes the container stateless and the deploy trivial.
- **Cost:** a 25 MB upload cap, and heavier backups.

### 5. Owner scoping in one data-access layer, not row-level security
- **Chose:** every query goes through `data/` with `userId` required, proven by an isolation test.
- **Didn't choose:** Postgres row-level security.
- **Why:** simpler in 48 hours, and the test makes the guarantee checkable. Row-level security is the documented next step.

### 6. One container: Express serves the static Next.js build
- **Chose:** a single service, a single origin, and in-process jobs.
- **Didn't choose:** separate web and API deploys, or a queue service.
- **Why:** one command locally, one click hosted, no CORS or cookie issues.
- **Cost:** one instance only; no Next.js server features.

### 7. Refusing over guessing, everywhere
- **Chose:** a provider error gives an error, low similarity gives a refusal, and unsupported sentences are flagged.
- **Didn't choose:** any fallback answering path.
- **Why:** the first user quote.

### 8. Follow-ups: rewrite, but search the original too
- **Chose:** one provider-agnostic call that rewrites a follow-up into a standalone question; search on both the rewrite and the original, merged; the rewrite shown as "Searched for: …"; earlier turns passed as conversation, never as sources.
- **Didn't choose:** searching only the raw follow-up ("What about 2023?" finds nothing useful), searching only the rewrite (a bad rewrite would hide the right pages), or an agentic retrieval loop.
- **Why:** follow-ups are how people ask. Searching both and checking every sentence against this turn's sources keeps a bad rewrite from turning into a wrong answer.
- **Cost:** one extra model call per follow-up; a failed rewrite is an error, not a silent fallback.

### 10. Page viewer: render on the server, show the passage beside the page
- **Chose:** the API renders the requested PDF page to PNG on demand with the pdfjs + `@napi-rs/canvas` renderer ingestion already uses for vision, behind the same owner check as everything else. The cited chunk is shown next to the page.
- **Didn't choose:** pdf.js in the browser (a second copy of pdfjs and its worker in the static build, and the whole PDF sent to the browser for one page), storing rendered page images (more bytes per version, more to delete), or highlighting the chunk on the page.
- **Why:** the renderer and its fonts already run in the one container, so this is one route and no new dependency. Chunks don't store page coordinates; matching chunk text back to positions after the fact could highlight the wrong cell, and a wrong highlight is worse than none.
- **Cost:** a render per page view (tens of milliseconds for these pages; cached privately for 5 minutes). Storing chunk positions at ingestion would make a true highlight possible later.

### 11. Gate 1 cutoff 0.20, from the sweep
- **Chose:** `SIMILARITY_CUTOFF=0.20`, inside the band (0.14 to 0.36) where the eval set loses no answer and refuses every off-topic question, nearer its low end.
- **Didn't choose:** a higher cutoff to catch on-topic unanswerable questions. They score 0.54 to 0.69, as high as answerable ones, so any cutoff that refused them would refuse most right answers too.
- **Why:** wrong answers were 0 at every cutoff, because gate 2 and the prompt refuse unsupported answers. So gate 1's job is to skip a pointless model call, and refusing an answerable question is the costlier mistake. The margin goes on that side.
- **Cost:** a vaguely related question between 0.20 and the answerable range costs one model call before gate 2 refuses it.

### 12. Gemini: flash-lite for chat, its own cutoff, embedding model per version
- **Chose:** `gemini-3.5-flash-lite` as Gemini's default chat and vision model; gate 1 cutoff 0.60 for `gemini-embedding-2`, a default per embedding model; each version records its embedding model and search uses only the configured one, with a Re-process action for the rest.
- **Didn't choose:** `gemini-3.8-flash` (newer, also free): in a probe it returned 503 for high demand, then took 28 to 64 s per short reply. One global cutoff: Gemini similarities for off-topic questions (0.53 to 0.56) are above OpenAI's for answerable ones (0.36), so 0.20 would never refuse anything on Gemini, and 0.60 would refuse most right answers on OpenAI. Re-parsing documents on a model change: the chunks are already stored, so only embeddings need redoing.
- **Why:** the free tier is how a reviewer tries the app, so the default must reply in seconds and accept images. Mixing two models' vectors gives meaningless similarities that gate 1 would trust.
- **Cost:** a documented second cutoff to keep in step with its sweep; documents from another model aren't searched until the user re-processes them.

### 9. Chat scope stored per chat
- **Chose:** each chat covers all documents or a selected set, in a `chat_documents` join table with `user_id` and cascades; search joins through `current_version_id`.
- **Didn't choose:** a per-question filter sent by the client.
- **Why:** the scope stays the same for the whole thread, and new versions and deletes are picked up by the schema without extra bookkeeping.
