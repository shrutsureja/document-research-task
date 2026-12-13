# Plan: Chat With Your Documents

Take-home build plan. 48 hours. TypeScript throughout: Next.js + Tailwind frontend, Express backend.

## Principles

1. **Provider-agnostic.** The app runs on Claude, OpenAI, Gemini or any other chat API behind one small adapter interface. No feature depends on one vendor.
2. **Grounding is checked by our server, not trusted from the model.** Citations are verified against the stored source text, whichever model wrote the answer.
3. **Tables are first-class.** They are extracted as structured tables and never split in a way that loses their headers.

## Model adapters

```ts
interface ChatProvider {
  streamAnswer(input: { system: string; messages: Msg[] }): AsyncIterable<string>;
  transcribePage?(input: { image: Buffer; pageText: string }): Promise<string>; // vision models only
}
interface EmbeddingProvider {
  model: string;
  dims: number;
  embed(texts: string[]): Promise<number[][]>;
}
```

- **Adapters:**
  - Anthropic and OpenAI first, since we have keys.
  - Gemini if time allows; adding it means writing one file.
- **Choosing a provider:** `LLM_PROVIDER`, `LLM_MODEL` and `EMBEDDING_PROVIDER` / `EMBEDDING_MODEL` in env.
- **Embeddings:**
  - Every stored embedding records its model.
  - Changing the embedding model requires a re-index, which is a script.
- **Prompts:** plain system + user messages, with no vendor-only features. Answers stream over SSE.
- **Errors:** if the provider fails, the user gets an error, never a guessed or fallback answer.

## Table extraction

Two layers. The first is deterministic and free; the second runs only when the first isn't confident.

**Layer 1: layout-based extraction (no AI)**
1. Read each page's text items with x/y positions (pdfjs).
2. Group items into lines by y-position, and find column boundaries from x-positions that repeat across consecutive lines.
3. A run of 3 or more lines sharing the same column boundaries is a table region. Convert it to a markdown table, using the first row as the header.
4. Give each table a confidence score from column consistency, empty-cell ratio and numeric alignment.

**Layer 2: vision transcription (any vision model)**

It runs on a page when:
- the page has almost no text layer (a scan), or
- a table was detected with low confidence (merged cells, no borders, wrapped cell text).

Steps:
1. Render the page to an image.
2. Send the image plus the page's text layer to `transcribePage`, which returns markdown with tables.
3. **Validation, against made-up cells:** every number in the transcription must appear in the page's text layer. If too many don't match, keep the layer 1 result and mark the page "table may be imperfect".
4. Scanned pages have no text layer to check against. Their transcription is labelled as a transcription in the source panel.

**Chunking**
- Text is split into chunks along paragraphs and headings.
- **A table is never split mid-row.** Large tables are split into row groups, and each group repeats the header row and the table's caption.
- Each chunk stores document, version, page and type (`text` or `table`).

**A table test set:** 3–4 real public PDFs with hard tables (financial statements, a spec sheet, a scanned page), with 15 questions whose answers are cell values. The README publishes accuracy for layer 1 alone and for layer 1 + layer 2.

## Answers and citations (provider-agnostic)

1. **Search:** top vector matches (pgvector) plus a few keyword matches (Postgres `tsvector`, which matters for codes, names and numbers), de-duplicated.
2. **Refusal gate 1:** if no chunk passes the similarity cutoff (raw cosine, never a merged rank score), refuse without calling the model. The cutoff is set from the eval set, not guessed.
3. **Prompt:** the model gets sources labelled `[S1]…[Sn]` inside delimiters, with any delimiter text inside documents escaped. It must end each factual sentence with the source id it came from, and say it can't find the answer if the sources don't contain it.
4. **Server-side check of every sentence:**
   - Its `[S#]` must be one of the sources we actually sent.
   - Every number, date and amount in the sentence must appear in the cited source. This is the key check for table answers.
   - There must be enough word overlap with the cited source.
   - Sentences that fail are marked "not supported by your documents" in the UI.
5. **Refusal gate 2:** if no sentence passes, the user gets the refusal instead of the answer.
6. **Sources panel:** for each citation, the source chunk (rendered as a table when it is one), document name, version and page, with the matching words highlighted. Clicking it opens that page of the PDF.

## How each requirement is met

| User said | What we build |
|---|---|
| A wrong answer is worse than no answer; show sources | Two refusal gates plus per-sentence checking on the server, as above. Every claim shows its source with page and version. |
| My documents are private | Every query goes through one data-access layer that requires the user's id; there is no query path without it. Files are stored under random ids and served only to their owner. A test signs in as user B and tries to read, search, cite and delete user A's documents, and every attempt must fail. The README says which model provider sees document text and links its data policy. |
| Newer versions must replace old ones | An explicit "upload new version" action on a document. The new version is fully processed first, then swapped in one transaction. After that the old version's chunks, embeddings and file are deleted. If processing fails, the old version stays live. Citations show the version. |
| Long PDFs full of tables | The two-layer table extraction, table-aware chunking, and background processing with progress shown. |
| Documents written by other people | Document text is passed as delimited data, with delimiter text inside documents escaped. The model has no tools. The system prompt says to treat document text as data and ignore instructions inside it. Answers are rendered with images and raw HTML stripped, so a planted document can't leak data through an image URL. A test document with planted instructions is part of the evals. |
| Delete means gone | Hard delete cascades through versions, chunks and embeddings, removes the files, and scrubs quoted snippets from saved chat messages (shown as "source deleted"). |

## Stack

- **Repo:** pnpm workspaces with `apps/web` (Next.js + Tailwind), `apps/api` (Express), and a shared types folder (zod).
- **Database:** Postgres + pgvector (HNSW index) as the only data store; files on a local volume.
- **Auth:** email + password (argon2), sessions in Postgres, httpOnly cookie.
- **Background work:** an in-process worker with a job status column; on startup it picks up jobs left mid-processing.
- **Page rendering:** pdfjs to an image for layer 2 and for the page viewer.
- **Run:** `docker compose up` starts Postgres, the API and the web app. `.env.example` only; no secrets in the repo.

## Out of scope (and why)

- **Sharing, teams, SSO, email verification, billing:** not asked for.
- **Formats other than PDF, .txt and .md:** time.
- **Multi-step agentic retrieval and rewriting follow-up questions:** they add risk to "wrong is worse than nothing" for little gain in 48 hours.
- **Postgres row-level security:** replaced by a single required-user-id data layer plus an isolation test. Listed in the README as the next hardening step.
- **A reranker:** only if evals show the similarity cutoff is badly calibrated.

## Timeline

| Hours | Work |
|---|---|
| 0–3 | **Table test first:** collect the hard-table PDFs and build layer 1 against them, so we know early how good deterministic extraction is |
| 3–7 | Scaffold, Docker Compose, schema, sign-up and login, provider adapters (Anthropic + OpenAI) |
| 7–14 | Upload, chunking, layer 2 for flagged pages, embeddings, progress status |
| 14–22 | Search, prompt, streaming answers, citation checking, refusal gates |
| 22–30 | Versions, delete, frontend (document list, chat, sources panel, page viewer) |
| 30–36 | Eval set (answerable, unanswerable, table, version, injection) to set the cutoff; isolation, version and delete tests; run the evals on two providers |
| 36–42 | Buffer, polish, Gemini adapter if time allows |
| 42–46 | README, AI notes, deploy |
| 46–48 | Demo video |

## Running through the whole build

- **`AI_NOTES.md`** from hour one: the AI setup (CLAUDE.md, prompts) and a log of every time the AI was wrong and how it was caught.
- **Small, frequent commits** with honest messages.

## Risks

- **Layer 1 misreads unusual tables.** The confidence score sends those pages to layer 2, and the table test set measures how often this happens.
- **The vision model makes up cells.** The number check against the text layer catches most of these on text PDFs. Scans can't be checked, so their transcriptions are labelled.
- **The sentence check is lexical.** It can reject a correct paraphrase (we prefer refusing to guessing) or let through a sentence that misreads a source. The evals report both rates.
- **Weaker models follow the citation format less reliably.** The evals run on two providers and the README reports both.
- **App-level isolation** depends on the data layer being the only path to the database. The isolation test guards it.

## The decision to defend

> Grounding is checked by our server, not trusted from the model: every number in an answer must appear in the source it cites, or the sentence is flagged, and with no supported sentence the app refuses. That works the same on any model.
