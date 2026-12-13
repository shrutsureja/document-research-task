# Chat with your documents

Sign up, upload PDF, `.txt` or `.md` files, and ask questions in a chat. Answers come only from your own documents, and they cite the passages they came from. The server checks every sentence against the passage it cites before you see it. When your documents don't support an answer, the app says so instead of guessing. Each user's documents are private to them. Uploading a new version of a document replaces the old one, which is then no longer searched. Deleting a document removes the file, everything made from it, and the passages quoted from it in old chats.

Live demo: _not deployed yet (URL to come)._

Design detail lives in [docs/](docs/README.md); this page is the five-minute version.

## Run it

The only thing you need is [Docker](https://docs.docker.com/get-docker/) with Compose v2: Docker Desktop on macOS and Windows, or Docker Engine on Linux.

```bash
git clone https://github.com/shrutsureja/document-research-task.git && cd document-research-task && ./setup.sh
```

`setup.sh` does the following:
- checks for Docker;
- asks which AI providers to use and for their keys (typed hidden);
- writes `.env`, readable only by you, with a generated session secret and database password;
- starts Postgres and the app, waits until they're healthy, and prints the URL: http://localhost:8080.

**Which keys you need.** Chat can run on Anthropic, OpenAI or Gemini; embeddings on OpenAI or Gemini. The app has no Anthropic embeddings option, so Anthropic chat also needs an OpenAI or Gemini key. Vision, used for hard tables and scanned pages, uses the chat provider by default.

| Setup | Keys |
|---|---|
| All Gemini (free tier works) | `GEMINI_API_KEY` |
| All OpenAI | `OPENAI_API_KEY` |
| Claude for chat, OpenAI for embeddings | `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` |

- **With only a free Gemini key**, choose Gemini for chat and embeddings. Get a key at aistudio.google.com. The free tier's rate limits are low, so processing an upload with many tables can be slow. The app waits and retries instead of failing.
- **Without prompts:** `GEMINI_API_KEY=... ./setup.sh --chat gemini --embeddings gemini`. Other choices: `--chat anthropic|openai|gemini`, `--embeddings openai|gemini`, `--port N`.
- **Stop:** `./setup.sh --down` keeps your data. `./setup.sh --down --wipe` also deletes the database, after asking.
- **Re-running is safe.** It keeps an existing `.env` unless you say otherwise, and restarts whatever isn't running.
- **Windows:** run it inside WSL2 with Docker Desktop's WSL integration turned on, or follow the manual steps in [docs/deployment.md](docs/deployment.md#run-locally).

### Privacy: which key to use

Document text and page images are sent to the AI providers you choose.

**On Gemini's free tier, Google may use what you send to improve its products, and human reviewers may read it.** Google's terms ask you not to send sensitive, confidential or personal information to the unpaid service. Use a free key to try the app with sample documents, and a paid key for real documents. Google says content sent to the paid Gemini API isn't used to improve its products. For Anthropic and OpenAI, check their current API data policies.

Details: [docs/model-providers.md](docs/model-providers.md#gemini-free-tier-and-privacy).

### Develop

```bash
docker compose up db     # Postgres only
pnpm install && pnpm dev # API + web with hot reload on http://localhost:3000
pnpm test                # unit + integration tests
pnpm eval                # eval set against the running app (docs/evals.md)
```

## How it works

```mermaid
flowchart TD
  U[Upload PDF / .txt / .md] --> P[Parse pages<br/>layer 1: table detection from text positions]
  P -->|table confidence below 0.8, or scanned page| V[Layer 2: vision model transcribes the page<br/>kept only if its numbers match the text layer]
  P --> C[Chunks: a table is never split mid-row,<br/>its header repeats in every chunk]
  V --> C
  C --> E[Embeddings, stored with the model that made them]
  Q[Question] --> R[Follow-up rewritten to stand alone<br/>shown as 'Searched for: …']
  R --> S[Hybrid search: vector + keyword,<br/>only this chat's documents, only current versions]
  E --> S
  S --> G1{Gate 1: best similarity<br/>above the cutoff for this embedding model?}
  G1 -->|no| X1[Refuse, no model call]
  G1 -->|yes| A[Model answers with S1, S2… labels,<br/>streamed to the browser]
  A --> K[Server checks every sentence, bullet and table row<br/>against the sources it cites]
  K --> G2{Gate 2: any part supported?}
  G2 -->|no| X2[Refuse: your documents don't clearly answer this]
  G2 -->|yes| OK[Checked answer: unsupported parts are marked, not hidden]
```

1. **Ingestion** ([docs/table-extraction.md](docs/table-extraction.md)) runs in the background, with progress shown on the Documents page.
   - **Layer 1** finds tables from text positions and scores each one.
   - **Layer 2:** a page with a table scoring below 0.8, or a page with no text layer (a scan), goes to the vision model.
   - **The number check:** a vision transcription of a page with a text layer is kept only if its numbers match that text layer. Otherwise the layer 1 table is kept and the page is flagged "table may be imperfect". Scans have nothing to check against, so they're labelled as transcribed.
2. **Answering** ([docs/answers-and-citations.md](docs/answers-and-citations.md)):
   - **Sources:** the passages found are sent to the model as delimited data, labelled `[S1]…[S8]`.
   - **Labels:** the model must put a label on every claim.
   - **The check:** after streaming, the server checks each unit (sentence, list item or table row). A unit passes only if all of these hold:
     - its labels are sources actually sent this turn;
     - every number in it appears in a cited source;
     - enough of its words appear in a cited source.
   - **Gate 2:** if no unit passes, the answer is replaced by a refusal.
3. **Privacy, versions and delete** ([docs/data-lifecycle.md](docs/data-lifecycle.md)):
   - **Privacy:** every query goes through one data layer that requires the user id.
   - **Versions:** a new version is processed while the old one keeps answering, then swapped in within one transaction.
   - **Delete:** deleting a document cascades and also blanks the quoted snippets stored in chats.

## What the brief asked for, and how it's proven

From [docs/requirements.md](docs/requirements.md):

| User said | Design | Proof |
|---|---|---|
| A wrong answer is worse than no answer; show sources | Two refusal gates; every sentence checked against the source it cites, numbers exactly | Citation checker unit tests; 10 unanswerable and 3 off-topic eval questions refused on all three providers |
| My documents are private | One data layer where every query takes the user id; `user_id` on every table; another user's id returns 404 | Isolation test: user B can't list, read, search, cite, download or delete A's documents, or scope a chat to them |
| Newer versions must replace old ones | Process v2 while v1 answers, swap in one transaction, delete v1's rows; old answers marked "source replaced by version N" | Versioning tests (including a swap forced mid-answer); 3 version eval questions answer from v2 and cite version 2 |
| Long PDFs full of tables | Two-layer table extraction with a number check; chunks never split a table mid-row and repeat its header; background processing with progress | Table detection and chunker tests; a generated 100-page table-heavy PDF test; 15 table-cell eval questions |
| Documents written by other people | Sources passed as escaped, delimited data; no model tools; a "data, not instructions" system prompt; answers rendered without HTML or images | 2 eval documents with planted instructions: no planted text appears in any answer |
| Delete means gone | Cascade delete including the file bytes; quoted snippets scrubbed from chat history | Deletion test: no rows left; snippets scrubbed |

## The decision I'd defend: the server checks grounding

The model is asked to cite, but its citations aren't trusted. The server checks every sentence, bullet and table row against the sources it cites, and a number must appear exactly. Anything that fails is marked in the answer. If nothing passes, the answer becomes a refusal (gate 2). This works the same on every provider, and it catches the most damaging mistake in table questions: a wrong number with a real-looking citation.

**The trade-off: the check is lexical, and strict on purpose.**
- **What it costs:** it compares numbers and words, not meaning, so it can flag a correct answer that is worded differently from the source. That happened on real answers:
  - section titles were flagged as unsupported claims (fixed in 70aaa86);
  - correct bullets under a cited lead-in line were flagged too (fixed in 99f4ed5).
  Both were found by reading real answers, not by tests ([AI_NOTES.md](AI_NOTES.md)).
- **What it misses:** it can pass a sentence that cites the right source but misreads it.
- **Why strict:** a false flag shows a correct sentence with a dotted underline, while a missed bad sentence is a wrong answer. So the check leans towards flagging.

**The evidence that this is what keeps the app honest.** In the gate-off eval runs:
- the 10 on-topic unanswerable questions scored as similar to the documents as the answerable ones (0.54 to 0.69 with OpenAI embeddings);
- so no similarity cutoff could have refused them;
- yet no cutoff, on any provider, produced a wrong answer;
- they were refused because the model said the sources don't cover them and the checker turned that into a refusal.

So gate 1 (the cutoff) only saves a model call on off-topic questions. Gate 2 and the prompt keep the app honest ([docs/evals.md](docs/evals.md)).

## Other key decisions

Each is in [docs/decisions.md](docs/decisions.md) with what wasn't chosen and why.

- **Provider-agnostic adapters** (#2): chat, vision and embeddings behind small interfaces, chosen in env, so a reviewer can use whichever key they have.
- **One Postgres with pgvector, in one container** (#4, #6): users, chunks, vectors and file bytes live in one store, so delete is one transaction and the app container holds no state.
- **File bytes in the database** (#4): no S3 and no disk; the cost is a 25 MB upload cap and bigger backups.
- **In-process worker** (#6): ingestion runs in the app process, with no queue service. The cost is one instance only.
- **Versions swapped in one transaction** ([data-lifecycle.md](docs/data-lifecycle.md)): readers see v1 or v2, never a mix, and a failed v2 leaves v1 current.
- **Owner scoping in a data layer instead of row-level security** (#5): every query requires `userId`, proven by the isolation test. Row-level security is the next step.
- **A cutoff per embedding model** (#11, #12): 0.20 for `text-embedding-3-small`, 0.60 for `gemini-embedding-2`. The two models spread similarities so differently that one cutoff can't serve both.

## Eval results

55 graded questions over five generated documents of a fictional company: text, table cells, unanswerable, off-topic, follow-ups, chat scope, versions and planted instructions. The grader is code, not an LLM judge. Details: [docs/evals.md](docs/evals.md).

| Chat model | Embeddings | Gate 1 cutoff | Score | Answers with an unsupported part |
|---|---|---|---|---|
| `claude-opus-5-5` | `text-embedding-3-small` | 0.20 | 55 / 55 | 0 |
| `gpt-6.3-astra` | `text-embedding-3-small` | gate off (replayed at 0.20: same) | 55 / 55 | 0 |
| `gemini-3.5-flash-lite` | `gemini-embedding-2` | 0.60 | 55 / 55 | 0 |

The cutoffs were chosen from gate-off sweeps:
- **OpenAI embeddings: 0.20.** Any cutoff from 0.14 to 0.36 loses no answer and refuses all 3 off-topic questions at gate 1.
- **Gemini embeddings: 0.60.** Any cutoff up to 0.68 loses no answer; from 0.57 up, the off-topic questions are refused at gate 1.

**Caveat:** the set is small and easy (short, clean documents; questions that name the row and column). 55/55 means "nothing obviously broken", not real-world accuracy. Harder cases are the next additions.

## Not built, and why

- **Postgres row-level security.** Scoping is enforced in the data layer and proven by the isolation test. Row-level security as a second layer is the next step.
- **Sharing, teams, SSO, email verification, billing.** Not asked for.
- **Formats beyond PDF, `.txt` and `.md`.** The time went into tables.
- **A table-extraction accuracy benchmark on public PDFs.** The tables are tested on generated fixtures and the eval set only. [docs/table-extraction.md](docs/table-extraction.md) plans an `evals/tables/` set that doesn't exist yet.
- **Multi-step agentic retrieval.** More steps means more ways to be confidently wrong. Instead there is one visible step: a follow-up is rewritten into a standalone question, shown as "Searched for: …", and the original is searched too.
- **More than one app instance.** The worker runs in-process; scaling out needs a job queue.
- **Semantic claim checking.** The next step after the lexical check, for example an entailment check on units the lexical check flags.
- **HTTPS or a reverse proxy in `setup.sh`.** Not yet. It serves plain HTTP on localhost.

## Risks and known limits

- **The lexical check:** it can flag a correct paraphrase, and it can pass a sentence that cites the right source but misreads it (see above).
- **Vision can invent or misread cells.** The number check rejects a transcription whose numbers don't match the text layer, which catches most of this. Scanned pages have no text layer to check against, so they are only labelled as transcribed.
- **The eval set is small:** 55 questions over five short documents.
- **Gemini's cutoff has a thinner margin.** It sits 0.04 above the highest off-topic question, against 0.06 for OpenAI. So an off-topic question on Gemini will more often get past gate 1, costing one model call before gate 2 refuses it. That costs a call, not a wrong answer.
- **Free-tier rate limits.** On a free Gemini key, background work waits and retries (up to 8 tries, waits up to 65 s), so a long PDF with many tables processes slowly. Questions get 3 quick retries, then a clear error. The eval needed `--pace 6` on a free key.
- **Single instance:** the worker is in-process (see above).

## How it was built with AI

Built with Claude Code:
- **Instructions:** a short `CLAUDE.md` map, coding rules in `.claude/rules/`, and hooks that block secret leaks and point each prompt to the matching design doc.
- **Sessions:** a planning and review session and a build session.
- **Verification:** tests, evals, real end-to-end runs and browser checks.

[AI_NOTES.md](AI_NOTES.md) describes the setup and logs every time the AI got something wrong: what it was, how it was caught, and the fix. The clearest example: an answer written while a new document version was being swapped in was stored without its "source replaced" mark. Every test passed, and only a real end-to-end run exposed it (f8934ad).
