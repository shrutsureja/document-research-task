# AI notes

How this project was built with an AI assistant, and every time the AI got something wrong.

## Setup

- **Assistant:** Claude Code (Claude Opus 5.5), in two kinds of session:
  - **A planning and review session.** It wrote the plan (`PLAN.md`) and the design docs with Shrut, split the work into blocks, and checked each block's report before accepting it.
  - **Build sessions.** Each did one block (ingestion, chat, versions, evals, Gemini and `setup.sh`, these docs), committed it in small pieces, and reported back: what was built, what was tested and what wasn't.
- **Design first.** `docs/` was written before the code. It covers requirements, architecture, table extraction, answers and citations, data lifecycle, providers, deployment and decisions. The AI is told to read the matching doc before changing a subsystem, and to update it in the same commit.
- **Project instructions:**
  - `CLAUDE.md` is a short map: commands, and where detail lives.
  - `.claude/rules/always.md` loads in every session. It holds the six product guarantees ("never weaken one"; a change that touches one updates its test), TypeScript rules, the rules for secrets and logging, and the working style. That style is small honest commits, a test with every behaviour change, and an entry here whenever the AI was wrong.
  - `api.md`, `web.md` and `rag.md` load only for matching paths. Examples:
    - only `data/` touches the database, with `userId` first;
    - another user's resource is a 404;
    - every API call goes through `lib/api.ts`;
    - an adapter or prompt changes only together with an eval run.
- **Claude Code hooks** (`.claude/hooks/`, registered in `.claude/settings.json`):
  - **`guard.sh`** runs before every edit and shell command. It blocks writing `.env` files or key-like strings, reading or staging `.env`, recursive force deletes and force pushes, and asks before any `git push`. It fails closed. It matches text, not intent: it blocked a harmless `grep` on a test copy's fake `.env`, and a command that only wrote these notes because they mention a delete command. That was the intended trade-off; the work went another way each time.
  - **`doc-router.mjs`** runs on every prompt. It adds a pointer to the matching `docs/` file.
  - Settings also deny reading `.env`.
- **Git pre-commit hook** (`.githooks/pre-commit`; enable with `git config core.hooksPath .githooks`). It refuses env files and key-like strings, then runs lint, typecheck and the unit tests. It applies to every commit, whether a person or the AI makes it.
- **How changes were verified.** Each is listed with what it can miss:
  - **Unit and integration tests** (`pnpm test`, against a real Postgres) for every behaviour change. Several bugs below passed them.
  - **Real end-to-end runs** with real providers: an upload through to `ready`, real questions, and a real v1 → v2 swap. These found bugs the tests didn't.
  - **Browser checks** of the pages, including the page viewer.
  - **The eval set** (`pnpm eval`, 55 questions) before and after prompt, checker and provider changes. The numbers go in the commit message and `docs/evals.md`.
  - **Independent re-checks:** the planning session re-read each build report against the commits before accepting it.
  - **Shrut** reading real answers in the browser. Several checker bugs below were found this way and by nothing else.

## The clearest example of the AI being wrong

**An answer written during a version swap missed its "replaced by version N" mark** (entry below, fixed in f8934ad).

It is the best example because every safeguard except a real run said the code was fine:
- the versioning tests passed;
- the design doc described the swap correctly;
- the AI had already closed the same timing gap for delete, so the pattern was known and was simply not carried over to versions.

The bug was silent: the answer was correct when written, cited a real passage, and only later showed old content without saying it had been replaced. That weakens guarantee 3 ("only the current version") in what the user sees. Only a real end-to-end run, asking a question while v2 was processing and then reading the database, showed it. The fix came with a test that forces the swap mid-answer, so it is now covered.

The checker bugs found by Shrut (section titles in 70aaa86, bullets in 99f4ed5) are a close second. Tests passed there too, because they only contained the answer shapes the AI had thought of.

## What was not verified

- **`setup.sh` was not run:**
  - on macOS or bash 3.2;
  - on a fresh machine;
  - on Windows/WSL2.
  It was tested on Linux in a temporary copy of the repo with fake keys. shellcheck was not run (not installed).
- **A long real PDF on a free Gemini key** was not tried. The eval documents are short. How slow a 30-page table-heavy upload is under free-tier rate limits is unmeasured.
- **Table extraction on real-world PDFs** has no accuracy figure. Tables are tested on generated fixtures and the eval set; the `evals/tables/` set planned in `docs/table-extraction.md` wasn't built.
- **The list-label fix (99f4ed5)** is covered by unit tests only: no eval question produces bullets under a labelled lead-in.
- **The OpenAI cost estimate** in `docs/evals.md` uses third-party prices, not OpenAI's own pricing page.
- **No hosted deployment** has been made yet.

## When the AI was wrong

Each entry: what it got wrong, how it was caught, the fix, and the commit. In the order they happened.

### 2026-12-13: pdfjs-dist v6 API written from memory of older versions
- **What:** the first page extractor called `doc.destroy()` and passed `isEvalSupported`. In pdfjs-dist 6, `destroy()` is on the loading task and `isEvalSupported` no longer exists.
- **Caught by:** running the extractor on a fixture (`TypeError: doc.destroy is not a function`), then `tsc` flagged the unknown option.
- **Fix:** `task.destroy()` and the option removed, in the layer 1 table detection commit.
- **Commit:** 9c60bfd (layer 1 table detection; logged in a8bee35)

### 2026-12-13: table detector dropped the last wrapped line of a table
- **What:** a rule that trims trailing single-cell lines off a table region (they are usually text after the table) also removed the wrapped second line of the last row's cell.
- **Caught by:** reading the markdown output for the `wrapped-cells.pdf` fixture before writing its test.
- **Fix:** only trim a trailing line when its gap is a normal row gap, not a wrapped-line gap. Same commit.
- **Commit:** 9c60bfd (logged in a8bee35)

### 2026-12-13: synthetic test data that didn't test what it claimed
- **What:** a synthetic "cell split into several text items" test placed the items 5pt apart, exactly the segment threshold, so it tested the threshold instead of the merge; the two-column prose case used 8-word lines with a threshold of "over 8 words".
- **Caught by:** the tests failing on the first run; checking the numbers showed the test data, not the detector, was wrong for the first, and the threshold was too loose for the second.
- **Fix:** realistic word gaps in the test; prose threshold lowered to over 5 words per cell.
- **Commit:** 9c60bfd (logged in a8bee35)

### 2026-12-13: guessed a model name
- **What:** the first config draft defaulted `VISION_MODEL` for OpenAI to a model id written from memory, not checked against OpenAI's current model list.
- **Caught by:** self-review before committing.
- **Fix:** no guessed default: `VISION_MODEL` is required when the vision provider differs from the chat provider.
- **Commit:** 86ba969 (config; logged in a8bee35)

### 2026-12-13: tool guidance suggested a fallback that breaks a design rule
- **What:** the Claude API reference used while writing the Anthropic adapter recommends enabling server-side refusal fallbacks (retry on another model) by default for `claude-opus-5-5`.
- **Caught by:** checking it against `docs/model-providers.md` ("no silent fallback") and guarantee 1 in `.claude/rules/always.md`.
- **Fix:** not enabled; a refusal is a `ProviderError("refused")`. The reason is written in `docs/model-providers.md`.
- **Commit:** a8bee35

### 2026-12-13: a test fixture generator that didn't produce what it claimed
- **What:** the generated 100-page PDF was meant to have a table with wrapped cells on every 10th page, so those pages would go to layer 2. The description column was so wide that no cell wrapped, and layer 1 scored those tables 1.0.
- **Caught by:** the integration test asserting exactly 10 vision calls got 0; printing layer 1's output for page 10 showed single-line cells.
- **Fix:** a narrower column in `test/large-pdf.ts` (the page then scores 0.75, "wrapped cells"), in the ingestion commit.
- **Commit:** 1ed19ce

### 2026-12-13: answer prompt let the model add remarks and guesses
- **What:** the first answer prompt only asked for labelled sentences. On real questions `claude-opus-5-5` added "The source doesn't state the currency or unit" to answers, and on an ambiguous question ("warehouse 3") guessed which warehouse was meant.
- **Caught by:** the citation check itself flagged those sentences (no label; "3" not in the source) during the real end-to-end run.
- **Fix:** the prompt now says to answer only what was asked, without remarks about what the sources leave out or assumptions about what the user meant. Rerun: four of four answers were a single supported sentence. There is no eval set yet to measure this properly; `pnpm eval` must be run before and after any further prompt change.
- **Commit:** 2c972f8

### 2026-12-13: citation checker flagged lead-in lines and unlabelled-but-supported sentences
- **What:** the first checker flagged every unit without its own `[S#]` label. On a real answer, a list lead-in ("What this looks like at different volumes:") and a sentence the model left unlabelled, though the next sentence cited the source that supports it, were both shown as "not supported by your documents". That's 3 false flags in one answer. The browser check before only used one-sentence answers, so it never showed this.
- **Caught by:** Shrut, in the browser, on a real multi-paragraph answer.
- **Fix:** short colon lead-ins before a list or table are structure and aren't checked. An unlabelled sentence is checked against its paragraph's labels, and its numbers and wording must still match. Re-running the checker on the same stored answer: 0 false flags, all claims still checked. Unit tests cover both rules and the cases that must still fail.
- **Commit:** 3b582ca

### 2026-12-13: provider connection errors reported as a bare "OpenAI API error."
- **What:** an upload failed with "OpenAI API error.", which had no status and no cause in the logs. The adapter treated a connection failure or timeout (no HTTP response) like any other API error.
- **Caught by:** Shrut saw the failed upload; the stored error and logs had nothing to diagnose it with.
- **Fix:** connection failures and timeouts now get their own messages, and failure logs carry the error class and status (never vendor message text).
- **Commit:** d9cfdd7

### 2026-12-13: chat page hid the question box on long answers
- **What:** the page used `min-h-screen`, so a long answer pushed the question box below the fold and it looked like the chat couldn't continue. I had noticed "the whole page scrolls" and reported it as minor.
- **Caught by:** Shrut ("why can I not continue the chat").
- **Fix:** fixed-height layout; only the thread scrolls and the question box is pinned.
- **Commit:** 4e827f8

### 2026-12-13: citation checker flagged section titles
- **What:** answers with bold section titles ("**Technical skills**", "**Other strengths from his summary and work**") got the "not supported" underline on each title. The checker only knew `#` headings as structure. The earlier lead-in fix covered lines ending in ":" and missed titles without a colon.
- **Caught by:** Shrut, on a real answer about a resume.
- **Fix:** a one-line paragraph followed by more of the answer is a title when it is entirely bold or plain, at most 8 words, with no label, number, date or amount, and no closing full stop. Re-checking that answer: 4 titles skipped, all 15 claims still checked. A title with a number is still checked (unit test).
- **Commit:** 70aaa86

### 2026-12-13: a failed version's number was reused
- **What:** when a new upload replaced an earlier failed version (one that never became current), the first code numbered the new version after removing the failed one, so it got the failed version's number again. Two different files would then have shown as "version 2".
- **Caught by:** an integration test written with the feature (failed v2, then a new upload).
- **Fix:** the next number is taken before the failed version is removed, so version numbers only go up (`data/versions.ts`, `docs/data-lifecycle.md`).
- **Commit:** 57c6929

### 2026-12-13: answers written during a version swap missed "replaced by version N"
- **What:** the swap marked stored answers that cited the old version. An answer still being generated when the swap committed was stored afterwards, citing v1 with no mark. I had closed the same timing gap for delete, but not for versions.
- **Caught by:** the real end-to-end run. A question asked while v2 was processing was answered from v1 (correct) but stored after the swap, and the database showed it without `replacedBy`.
- **Fix:** `addMessage` reads each cited document's current version under the same row lock as the swap and delete, and marks replaced sources. A test makes the swap happen mid-answer.
- **Commit:** f8934ad

### 2026-12-13: first eval set couldn't place the cutoff
- **What:** I wrote the unanswerable questions as "close to the documents, not covered", as the plan said, and planned to pick gate 1's cutoff from them. All of them scored 0.54 to 0.69, as high as the answerable ones, and the set had no off-topic questions. So the sweep had nothing that gate 1 could separate. Picking from it alone would have meant either any cutoff from 0 to 0.36 (no information) or a high one that refuses right answers.
- **Caught by:** reading the first sweep table: wrong answers 0 and identical counts from 0.00 to 0.35.
- **Fix:** added three off-topic questions (0.06 to 0.14), which is what gate 1 is for, and chose the cutoff from the gap between them and the lowest answerable question. The docs now say plainly that on-topic unanswerable questions are caught by gate 2, not gate 1.
- **Commit:** 4e5fda7

### 2026-12-13: correct bullets under a labelled lead-in flagged "cites no source"
- **What:** an answer with "**Breakdown per minute** [S5]" followed by four unlabelled bullets, each a value from the S5 table, had every bullet flagged unsupported. I gave unlabelled table rows the label of the line before the table and unlabelled sentences their paragraph's label, but left unlabelled list items with none.
- **Caught by:** Shrut, on a real answer.
- **Fix:** an unlabelled list item takes the labels of its lead-in line (or that line's paragraph), and nothing further back. The numbers and wording are still checked against those sources, so a wrong number in a bullet is still flagged (unit tests for both, and for a list with no labelled lead-in).
- **Commit:** 99f4ed5

### 2026-12-13: the eval set didn't exercise the bullet fix
- **What:** after the list-label fix (99f4ed5), I re-ran the eval set and it scored 55/55 again. That looked like confirmation, but no question in the set produces bullets under a labelled lead-in, so the run couldn't have caught a regression in that fix, or the original bug.
- **Caught by:** writing up the run in `docs/evals.md`: checking what the set covers before calling the fix confirmed.
- **Fix:** `docs/evals.md` says plainly that the set doesn't exercise the fix and that its unit tests do, and names a breakdown-list question as the next addition. Not yet added.
- **Commit:** bf9cce1

### 2026-12-13: a Gemini check ran with a Claude model name
- **What:** to try layer 2 on Gemini I overrode the provider to `gemini` but not the model. `LLM_MODEL` from `.env` still named a Claude model, so the run sent a Claude model id to Google. Later, an override set the embedding provider to Gemini while `.env` still named an OpenAI embedding model.
- **Caught by:** the failed call, and reading which settings the container actually got.
- **Fix:** config now refuses to start when a model id's vendor prefix doesn't match its provider, naming the variable to change. Overrides for eval runs set every model explicitly.
- **Commit:** 380ed5b

### 2026-12-13: search would have mixed embedding models of the same size
- **What:** chunks stored their embedding model, but search filtered only on the dimension. OpenAI's `text-embedding-3-small` and Gemini's `gemini-embedding-2` are both 1536 here, so switching `EMBEDDING_PROVIDER` would have compared Gemini query vectors with OpenAI chunk vectors and returned meaningless similarities, and gate 1 would have trusted them. The provider docs also told users to run `pnpm reindex`, a command I never wrote.
- **Caught by:** the Gemini block's requirement to handle mixed models, checked against `search.ts`.
- **Fix:** each version records its embedding model; search only uses the configured model; other documents get a Re-process action that re-embeds the stored chunks. Integration tests cover all three.
- **Commit:** 73e071e

### 2026-12-13: adding the Gemini SDK broke the Docker build
- **What:** `@google/genai` depends on `protobufjs`, which has an install script. pnpm printed an "approve builds" notice locally and carried on, and I committed. In the image, `pnpm install --frozen-lockfile` fails on an unapproved build script (`ERR_PNPM_IGNORED_BUILDS`), so `docker compose up --build` broke.
- **Caught by:** rebuilding the app container for the Gemini eval.
- **Fix:** `protobufjs: false` in `allowBuilds` (pnpm-workspace.yaml); the image builds and real Gemini calls work without the script. Lesson: rebuild the image after any dependency change, not only run the tests.
- **Commit:** 3227189

### 2026-12-13: setup.sh reset the database password on reconfigure
- **What:** when `.env` was rewritten and a database volume already existed, the script assumed the volume used compose's default password. A volume that setup.sh itself had created uses a generated one, so after "Keep it? n" the app failed with "password authentication failed".
- **Caught by:** the reconfigure test in a temporary copy of the repo.
- **Fix:** with an existing volume, carry over `POSTGRES_PASSWORD` from the current `.env`, and use the compose default only when there is none. Re-tested: reconfigure onto the existing volume starts the app.
- **Commit:** 55a922b
