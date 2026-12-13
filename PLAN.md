# Plan: Chat With Your Documents

Take-home build plan. 48 hours. TypeScript throughout: Next.js + Tailwind frontend, Express backend.

## The core idea: answer from the real pages

Most RAG apps extract text, try to rebuild tables from it, chunk it, and hope. Complex tables (merged cells, no borders, tables spanning pages) are exactly where that breaks.

This app makes the **page** the unit of retrieval, and at answer time gives Claude the **original PDF pages**, so the model sees the real table layout.

1. **Upload:** split the PDF into pages and extract each page's text (pdfjs).
2. **Pages that look like tables, or have little text:** Claude writes a markdown transcription of the page. It is used only to make the page findable by search. A side effect: scanned pages become searchable too.
3. **Search:** each page gets an embedding (OpenAI `text-embedding-3-small`) and a Postgres keyword index (`tsvector`). Long pages are split into pieces for embedding, but a match always returns the whole page.
4. **Answering:**
   - Take the best 4–6 pages and copy them into a small temporary PDF (pdf-lib).
   - Send it to Claude (`claude-opus-5-5`, streamed) as a `document` block with Citations enabled.
   - Claude reads the real tables and cites exact text with page numbers.
   - The server maps sub-PDF page numbers back to the original document and version.
5. **Viewer:** clicking a citation opens that page of the original PDF, with the quote highlighted if time allows.

Why: less code than a table parser, better on messy tables, and every claim is traceable to a page the user can look at.

## How each requirement is met

| User said | What we build |
|---|---|
| A wrong answer is worse than no answer; show sources | The server refuses in two cases: no page passes the similarity cutoff (raw cosine, never a merged rank score), or Claude's answer comes back without citations. Every answer shows verbatim quotes with document, version and page. |
| My documents are private | Every query goes through one data-access layer that requires the user's id; there is no query path without it. Files are stored under random ids and served only to their owner. A test signs in as user B and tries to read, search, cite and delete user A's documents, and every attempt must fail. PDF bytes go to Claude inline in the request (no Anthropic file storage). The README states the Anthropic API's data retention honestly. |
| Newer versions must replace old ones | An explicit "upload new version" action on a document. The new version is fully processed first, then swapped in one transaction. After that the old version's pages, embeddings and file are deleted. If processing fails, the old version stays live. Citations show the version. |
| Long PDFs full of tables | The page approach above. Background processing with a progress status. |
| Documents written by other people | Document content goes in `document` blocks, never mixed into instructions. The model has no tools. The system prompt says to treat document text as data and ignore instructions inside it. Answers are rendered with images and raw HTML stripped, so a planted document can't leak data through an image URL. A test document with planted instructions is part of the evals. |
| Delete means gone | Hard delete cascades through versions, pages and embeddings, removes the files, and scrubs quoted snippets from saved chat messages (shown as "source deleted"). |

## Stack

- **Repo:** pnpm workspaces with `apps/web` (Next.js + Tailwind), `apps/api` (Express), and a shared types folder (zod).
- **Database:** Postgres + pgvector (HNSW index) as the only data store; files on a local volume.
- **Auth:** email + password (argon2), sessions in Postgres, httpOnly cookie.
- **Background work:** an in-process worker with a job status column; on startup it picks up jobs left mid-processing.
- **Search:** top vector matches plus a few keyword matches, de-duplicated.
- **Models:**
  - `claude-opus-5-5` for answers and page transcription.
  - Server-side refusal fallback enabled, and `stop_reason` checked.
  - Sonnet 5.5 or Haiku 5.5 only if we choose to cut cost.
- **Run:** `docker compose up` starts Postgres, the API and the web app. `.env.example` only; no secrets in the repo.

## Out of scope (and why)

- **Sharing, teams, SSO, email verification, billing:** not asked for.
- **Formats other than PDF, .txt and .md:** time.
- **Multi-step agentic retrieval and rewriting follow-up questions:** they add risk to "wrong is worse than nothing" for little gain in 48 hours.
- **Postgres row-level security:** replaced by a single required-user-id data layer plus an isolation test. Listed in the README as the next hardening step.
- **Reranker:** only if evals show the similarity cutoff is badly calibrated.

## Timeline

| Hours | Work |
|---|---|
| 0–2 | **Test the core idea first:** confirm a PDF built from copied pages gets page-level citations back from Claude. If not, fall back to sending page text as custom-content documents with citations. |
| 2–6 | Scaffold, Docker Compose, schema, sign-up and login |
| 6–14 | Upload, page splitting, transcription of flagged pages, embeddings, progress status |
| 14–22 | Search, answers with citations, refusal rules, streaming |
| 22–30 | Versions, delete, frontend (document list, chat, page viewer) |
| 30–36 | About 25 test questions (answerable, unanswerable, table, version, injection) to set the refusal cutoff; isolation, version and delete tests |
| 36–42 | Buffer and polish |
| 42–46 | README, AI notes, deploy |
| 46–48 | Demo video |

## Running through the whole build

- **`AI_NOTES.md`** from hour one: the AI setup (CLAUDE.md, prompts) and a log of every time the AI was wrong and how it was caught.
- **Small, frequent commits** with honest messages.

## Risks

- **Cost and speed per question.**
  - Cost: about 5 pages with images, roughly $0.05–0.10 per answer on Opus 5.5.
  - Speed: answers stream, so the user sees text arriving while Claude reads the pages.
- **Pages that are only images can't be quoted exactly.** For those we cite our own transcription and label it as one.
- **Whole-page matching** can rank a long mixed page poorly. Embedding smaller pieces while returning the whole page reduces that.
- **App-level isolation** depends on the data layer being the only path to the database. The isolation test guards it.

## The decision to defend

> Claude sees the original page, not my guess at the table, and every claim has to carry an exact quote from it, or the server refuses.
