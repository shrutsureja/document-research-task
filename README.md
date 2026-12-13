# Chat with your documents

Sign up, upload documents (PDF, Markdown, text) and ask questions. Answers come only from your own current documents, with citations that are checked against the passages they cite. When the documents don't support an answer, the app says so instead of guessing.

How it works and why: [docs/](docs/README.md).

## Run it

You need only [Docker](https://docs.docker.com/get-docker/) with Compose v2 (Docker Desktop on macOS and Windows, Docker Engine on Linux).

```bash
git clone https://github.com/shrutsureja/document-research-task.git && cd document-research-task && ./setup.sh
```

`setup.sh` checks Docker, asks which AI providers to use and for their keys (typed hidden), writes `.env` (readable only by you) with a generated session secret and database password, starts Postgres and the app, and prints the URL: http://localhost:8080.

- **With only a free Gemini key**, choose Gemini for chat and embeddings. Get a key at aistudio.google.com.
- **Without prompts:** `GEMINI_API_KEY=... ./setup.sh --chat gemini --embeddings gemini`. Other choices: `--chat anthropic|openai|gemini`, `--embeddings openai|gemini`, `--port N`.
- **Stop:** `./setup.sh --down` (data is kept). `./setup.sh --down --wipe` also deletes the database, after asking.
- Re-running is safe: it keeps an existing `.env` unless you say otherwise, and restarts what isn't running.
- **Windows:** run it inside WSL2 (with Docker Desktop's WSL integration on), or follow the manual steps in [docs/deployment.md](docs/deployment.md#run-locally).

### Privacy: which key to use

Document text and page images go to the AI providers you choose. **On Gemini's free tier, Google may use what you send to improve its products, and human reviewers may read it.** Google's terms ask you not to send sensitive, confidential or personal information to the unpaid service. Use a free key to try the app with sample documents. For real documents, use a paid key. Google says paid Gemini API content isn't used to improve its products; for Anthropic and OpenAI, check their current API data policies. Details: [docs/model-providers.md](docs/model-providers.md#gemini-free-tier-and-privacy).

## Develop

```bash
docker compose up db     # Postgres only
pnpm install && pnpm dev # API + web with hot reload on http://localhost:3000
pnpm test                # unit + integration tests
pnpm eval                # eval set against the running app (docs/evals.md)
```
