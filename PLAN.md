# Build plan

Take-home: "chat with your documents". 48 hours. TypeScript throughout: Next.js + Tailwind frontend, Express backend.

This file is the build order. **What** we build, **how** and **why** live in [docs/](docs/README.md).

## In one paragraph

Users sign up, upload PDFs (and .txt or .md), and ask questions. The app answers only from their own current documents, and shows the page and version behind every claim. A server-side check flags any sentence whose numbers or wording aren't in the cited source, and the app refuses when nothing supports an answer. Tables get a two-layer extraction pipeline: layout-based first, then a vision model only on weak pages, with its output checked against the page's text. It runs on Claude, OpenAI or Gemini through small adapters. It ships as one container plus Postgres: `docker compose up` locally, and a one-click Render blueprint hosted.

## Timeline

| Hours | Work | Done when |
|---|---|---|
| 0–3 | **Table test first:** collect hard-table PDFs, build layer 1 table detection against them | Fixture pages turn into correct markdown tables, or we know exactly where they don't |
| 3–7 | Scaffold (pnpm workspaces), Dockerfile, compose, env schema, migrations, sign-up and login, provider adapters (Anthropic + OpenAI) | `docker compose up` serves a login page; adapters stream a test reply |
| 7–14 | Upload, page splitting, chunking, layer 2 for flagged pages, embeddings, progress | A 100-page table-heavy PDF processes with visible progress |
| 14–22 | Search with chat scope, follow-up rewrite, gate 1, prompt, streaming, citation checking, gate 2 | Answers stream with checked citations; follow-ups are rewritten and searched both ways; unanswerable questions refuse |
| 22–30 | Versions, delete (including scoped chats), frontend (document list, chat with scope picker and "Searched for", sources panel, page viewer) | Full user flow works in the browser |
| 30–36 | Eval set and cutoff tuning; isolation, versioning, deletion tests; evals on two providers | `pnpm test` and `pnpm eval` pass and print numbers |
| 36–42 | Buffer, polish, Gemini adapter if time allows, Render blueprint | Hosted URL works |
| 42–46 | README (run, how it works, decisions, not built, risks, eval numbers), AI_NOTES | |
| 46–48 | Demo video | |

## Throughout

- **`AI_NOTES.md`** from hour one: the AI setup (CLAUDE.md, `.claude/` rules and hooks, prompts) and a log of every time the AI was wrong and how it was caught.
- **Small, frequent commits** with honest messages. Docs are updated in the same commit as the behaviour they describe.

## Out of scope (and why)

- **Sharing, teams, SSO, email verification, billing:** not asked for.
- **Formats other than PDF, .txt and .md:** time.
- **Agentic multi-step retrieval:** it adds risk to "wrong is worse than nothing" for little gain in 48 hours. (Follow-up rewriting was moved into scope: one rewrite call, with the original question searched too and the rewrite shown to the user.)
- **Postgres row-level security:** owner scoping in one data layer plus an isolation test instead. It's the documented next step.
- **Multiple app instances:** the in-process worker assumes one instance.

## Risks

- **Layer 1 misreads unusual tables.** Low confidence routes those pages to layer 2, and the table evals measure it.
- **The vision model makes up cells.** The number check against the text layer catches most of these; scans are labelled.
- **The sentence check is lexical.** It can flag a correct paraphrase or miss a misreading. The evals report both rates.
- **Weaker models follow the citation format less reliably.** Evals run on two providers, and the README reports both.
- **Data goes to model providers.** The README names them and their data policies.

## The decision to defend

> Grounding is checked by our server, not trusted from the model: every number in an answer must appear in the source it cites, or the sentence is flagged, and with no supported sentence the app refuses. That works the same on any model.
