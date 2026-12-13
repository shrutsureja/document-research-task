# AI notes

## Setup

- **Assistant:** Claude Code.
- **Project instructions:** `CLAUDE.md` (a short map), and `.claude/rules/` for coding rules: `always.md` for every session; `api.md`, `web.md` and `rag.md` scoped by path.
- **Hooks** (`.claude/hooks/`):
  - a guard that blocks secret leaks, destructive commands and force pushes
  - a router that points each prompt to the matching design doc in `docs/`
- **Git pre-commit check** (`.githooks/`): blocks committing env files or key-like strings.
- **Design first:** `docs/` was written before code, and the AI is told to read the matching doc before changing a subsystem.

## When the AI was wrong

Each entry: what it got wrong, how it was caught, and the fix.

<!-- Add entries as they happen, with the date and the commit that fixed it. -->

### 2026-12-13: pdfjs-dist v6 API written from memory of older versions
- **What:** the first page extractor called `doc.destroy()` and passed `isEvalSupported`. In pdfjs-dist 6, `destroy()` is on the loading task and `isEvalSupported` no longer exists.
- **Caught by:** running the extractor on a fixture (`TypeError: doc.destroy is not a function`), then `tsc` flagged the unknown option.
- **Fix:** `task.destroy()` and the option removed, in the layer 1 table detection commit.

### 2026-12-13: table detector dropped the last wrapped line of a table
- **What:** a rule that trims trailing single-cell lines off a table region (they are usually text after the table) also removed the wrapped second line of the last row's cell.
- **Caught by:** reading the markdown output for the `wrapped-cells.pdf` fixture before writing its test.
- **Fix:** only trim a trailing line when its gap is a normal row gap, not a wrapped-line gap. Same commit.

### 2026-12-13: synthetic test data that didn't test what it claimed
- **What:** a synthetic "cell split into several text items" test placed the items 5pt apart, exactly the segment threshold, so it tested the threshold instead of the merge; the two-column prose case used 8-word lines with a threshold of "over 8 words".
- **Caught by:** the tests failing on the first run; checking the numbers showed the test data, not the detector, was wrong for the first, and the threshold was too loose for the second.
- **Fix:** realistic word gaps in the test; prose threshold lowered to over 5 words per cell.

### 2026-12-13: guessed a model name
- **What:** the first config draft defaulted `VISION_MODEL` for OpenAI to a model id written from memory, not checked against OpenAI's current model list.
- **Caught by:** self-review before committing.
- **Fix:** no guessed default: `VISION_MODEL` is required when the vision provider differs from the chat provider.

### 2026-12-13: tool guidance suggested a fallback that breaks a design rule
- **What:** the Claude API reference used while writing the Anthropic adapter recommends enabling server-side refusal fallbacks (retry on another model) by default for `claude-opus-5-5`.
- **Caught by:** checking it against `docs/model-providers.md` ("no silent fallback") and guarantee 1 in `.claude/rules/always.md`.
- **Fix:** not enabled; a refusal is a `ProviderError("refused")`. The reason is written in `docs/model-providers.md`.

### 2026-12-13: a test fixture generator that didn't produce what it claimed
- **What:** the generated 100-page PDF was meant to have a table with wrapped cells on every 10th page, so those pages would go to layer 2. The description column was so wide that no cell wrapped, and layer 1 scored those tables 1.0.
- **Caught by:** the integration test asserting exactly 10 vision calls got 0; printing layer 1's output for page 10 showed single-line cells.
- **Fix:** a narrower column in `test/large-pdf.ts` (the page then scores 0.75, "wrapped cells"), in the ingestion commit.

### 2026-12-13: answer prompt let the model add remarks and guesses
- **What:** the first answer prompt only asked for labelled sentences. On real questions `claude-opus-5-5` added "The source doesn't state the currency or unit" to answers, and on an ambiguous question ("warehouse 3") guessed which warehouse was meant.
- **Caught by:** the citation check itself flagged those sentences (no label; "3" not in the source) during the real end-to-end run.
- **Fix:** the prompt now says to answer only what was asked, without remarks about what the sources leave out or assumptions about what the user meant. Rerun: four of four answers were a single supported sentence. There is no eval set yet to measure this properly; `pnpm eval` must be run before and after any further prompt change.

### 2026-12-13: citation checker flagged lead-in lines and unlabelled-but-supported sentences
- **What:** the first checker flagged every unit without its own `[S#]` label. On a real answer, a list lead-in ("What this looks like at different volumes:") and a sentence the model left unlabelled, though the next sentence cited the source that supports it, were both shown as "not supported by your documents". That's 3 false flags in one answer. The browser check before only used one-sentence answers, so it never showed this.
- **Caught by:** Shrut, in the browser, on a real multi-paragraph answer.
- **Fix:** short colon lead-ins before a list or table are structure and aren't checked. An unlabelled sentence is checked against its paragraph's labels, and its numbers and wording must still match. Re-running the checker on the same stored answer: 0 false flags, all claims still checked. Unit tests cover both rules and the cases that must still fail.

### 2026-12-13: provider connection errors reported as a bare "OpenAI API error."
- **What:** an upload failed with "OpenAI API error.", which had no status and no cause in the logs. The adapter treated a connection failure or timeout (no HTTP response) like any other API error.
- **Caught by:** Shrut saw the failed upload; the stored error and logs had nothing to diagnose it with.
- **Fix:** connection failures and timeouts now get their own messages, and failure logs carry the error class and status (never vendor message text).

### 2026-12-13: chat page hid the question box on long answers
- **What:** the page used `min-h-screen`, so a long answer pushed the question box below the fold and it looked like the chat couldn't continue. I had noticed "the whole page scrolls" and reported it as minor.
- **Caught by:** Shrut ("why can I not continue the chat").
- **Fix:** fixed-height layout; only the thread scrolls and the question box is pinned.

### 2026-12-13: citation checker flagged section titles
- **What:** answers with bold section titles ("**Technical skills**", "**Other strengths from his summary and work**") got the "not supported" underline on each title. The checker only knew `#` headings as structure. The earlier lead-in fix covered lines ending in ":" and missed titles without a colon.
- **Caught by:** Shrut, on a real answer about a resume.
- **Fix:** a one-line paragraph followed by more of the answer is a title when it is entirely bold or plain, at most 8 words, with no label, number, date or amount, and no closing full stop. Re-checking that answer: 4 titles skipped, all 15 claims still checked. A title with a number is still checked (unit test).

### 2026-12-13: answers written during a version swap missed "replaced by version N"
- **What:** the swap marked stored answers that cited the old version. An answer still being generated when the swap committed was stored afterwards, citing v1 with no mark. I had closed the same timing gap for delete, but not for versions.
- **Caught by:** the real end-to-end run. A question asked while v2 was processing was answered from v1 (correct) but stored after the swap, and the database showed it without `replacedBy`.
- **Fix:** `addMessage` reads each cited document's current version under the same row lock as the swap and delete, and marks replaced sources. A test makes the swap happen mid-answer.

### 2026-12-13: first eval set couldn't place the cutoff
- **What:** I wrote the unanswerable questions as "close to the documents, not covered", as the plan said, and planned to pick gate 1's cutoff from them. All of them scored 0.54 to 0.69, as high as the answerable ones, and the set had no off-topic questions. So the sweep had nothing that gate 1 could separate. Picking from it alone would have meant either any cutoff from 0 to 0.36 (no information) or a high one that refuses right answers.
- **Caught by:** reading the first sweep table: wrong answers 0 and identical counts from 0.00 to 0.35.
- **Fix:** added three off-topic questions (0.06 to 0.14), which is what gate 1 is for, and chose the cutoff from the gap between them and the lowest answerable question. The docs now say plainly that on-topic unanswerable questions are caught by gate 2, not gate 1.

### 2026-12-13: correct bullets under a labelled lead-in flagged "cites no source"
- **What:** an answer with "**Breakdown per minute** [S5]" followed by four unlabelled bullets, each a value from the S5 table, had every bullet flagged unsupported. I gave unlabelled table rows the label of the line before the table and unlabelled sentences their paragraph's label, but left unlabelled list items with none.
- **Caught by:** Shrut, on a real answer.
- **Fix:** an unlabelled list item takes the labels of its lead-in line (or that line's paragraph), and nothing further back. The numbers and wording are still checked against those sources, so a wrong number in a bullet is still flagged (unit tests for both, and for a list with no labelled lead-in).

### 2026-12-13: search would have mixed embedding models of the same size
- **What:** chunks stored their embedding model, but search filtered only on the dimension. OpenAI's `text-embedding-3-small` and Gemini's `gemini-embedding-2` are both 1536 here, so switching `EMBEDDING_PROVIDER` would have compared Gemini query vectors with OpenAI chunk vectors and returned meaningless similarities, and gate 1 would have trusted them. The provider docs also told users to run `pnpm reindex`, a command I never wrote.
- **Caught by:** the Gemini block's requirement to handle mixed models, checked against `search.ts`.
- **Fix:** each version records its embedding model; search only uses the configured model; other documents get a Re-process action that re-embeds the stored chunks. Integration tests cover all three.


### 2026-12-13: adding the Gemini SDK broke the Docker build
- **What:** `@google/genai` depends on `protobufjs`, which has an install script. pnpm printed an "approve builds" notice locally and carried on, and I committed. In the image, `pnpm install --frozen-lockfile` fails on an unapproved build script (`ERR_PNPM_IGNORED_BUILDS`), so `docker compose up --build` broke.
- **Caught by:** rebuilding the app container for the Gemini eval.
- **Fix:** `protobufjs: false` in `allowBuilds` (pnpm-workspace.yaml); the image builds and real Gemini calls work without the script. Lesson: rebuild the image after any dependency change, not only run the tests.

### 2026-12-13: setup.sh reset the database password on reconfigure
- **What:** when `.env` was rewritten and a database volume already existed, the script assumed the volume used compose's default password. A volume that setup.sh itself had created uses a generated one, so after "Keep it? n" the app failed with "password authentication failed".
- **Caught by:** the reconfigure test in a temporary copy of the repo.
- **Fix:** with an existing volume, carry over `POSTGRES_PASSWORD` from the current `.env`, and use the compose default only when there is none. Re-tested: reconfigure onto the existing volume starts the app.
