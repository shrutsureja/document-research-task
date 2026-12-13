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
