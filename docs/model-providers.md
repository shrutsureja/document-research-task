# Model providers

The app isn't tied to one AI vendor. Every model call goes through a small interface, and the provider is chosen in env.

## Interfaces

In `apps/api/src/providers/types.ts`:

```ts
interface ChatProvider {
  readonly name: string;
  readonly model: string;
  streamAnswer(input: { system: string; messages: Msg[]; maxTokens: number }): AsyncIterable<string>;
  transcribePage?(input: { image: Buffer; pageText: string }): Promise<string>; // vision-capable only
}

interface EmbeddingProvider {
  readonly name: string;
  readonly model: string;
  readonly dims: number;
  embed(texts: string[], purpose?: "document" | "query"): Promise<number[][]>;
}
```

Every failure is a `ProviderError` with a code: `not_configured` (no key), `refused` (the model declined), `truncated` (hit the token limit), `upstream` (API or network error). A refusal or a truncated reply is never passed on as an answer.

Error messages are safe to show users: they never contain the key or the vendor's raw error text. `upstreamMessage` in `types.ts` turns 401/403 into "rejected the API key… check `<KEY_VAR>`" and 429 into "rate limit or quota exceeded… check the account's usage and billing". A 429 whose error type is `insufficient_quota` (an empty balance, which retrying won't fix) says "the account has no remaining credit or quota" instead. Upload failures show these messages on the document.

## Adapters

| Provider | Chat | Vision | Embeddings | Status |
|---|---|---|---|---|
| Anthropic | yes | yes | no (pair with OpenAI or Gemini embeddings) | build first |
| OpenAI | yes | yes | yes | build first |
| Gemini | yes | yes | yes | built |

Each adapter is one file in `apps/api/src/providers/` and uses that vendor's official SDK. `providers/index.ts` builds them from config.

- **Anthropic** (`anthropic.ts`, `@anthropic-ai/sdk`): `messages.stream`, streaming only `text_delta` events. Thinking is left at the model default (adaptive on `claude-opus-5-5`). The SDK's server-side refusal fallback (retrying a refused request on another model) is deliberately **not** enabled: it would silently change which model answered. A refusal becomes `ProviderError("refused")`.
- **OpenAI** (`openai.ts`, `openai`): the Responses API with `stream: true`, streaming `response.output_text.delta`; refusal, incomplete and failed events become errors. Requests set `store: false` so OpenAI doesn't keep them as stored responses. Embeddings go in batches of 256, are re-ordered by index, and their dimension is checked against `EMBEDDING_DIMS`.
- **Gemini** (`gemini.ts`, `@google/genai`): `models.generateContentStream` with the system prompt as `systemInstruction` and assistant turns sent as role `model`. A `promptFeedback.blockReason`, or a finish reason of `SAFETY`, `RECITATION`, `BLOCKLIST`, `PROHIBITED_CONTENT`, `SPII`, `IMAGE_SAFETY` or `LANGUAGE`, is `refused`; `MAX_TOKENS` is `truncated`. Vision sends the page PNG as `inlineData` next to the text layer. Embeddings use `gemini-embedding-2` with `outputDimensionality: 1536`, so they fit the existing column; each text is its own `Content` (one vector each), 100 per request. The model has no `task_type`, so texts carry the documented prefixes: `title: none | text: …` for chunks, `task: search result | query: …` for questions. Vectors are normalised to unit length before storing (the docs say `gemini-embedding-2` renormalises non-default dimensions; normalising again is harmless and also covers `gemini-embedding-001`, which needs it). The SDK's own retries are off (`retryOptions.attempts: 1`): ours, below, honour Google's retry delay.
- **Retries** (`retry.ts`): 429 and 503 are retried with exponential backoff and jitter; when the error carries a RetryInfo `retryDelay` (e.g. `"37s"`), that wait is used instead, capped. Background work (ingestion embeddings, vision) tries up to 8 times with waits up to 65 s, so a large PDF on a free key finishes slowly rather than failing; a question tries 3 times with waits up to 10 s, so a user isn't left waiting a minute. For chat only opening the stream is retried, never a stream that has started. Other statuses are not retried.
- **Missing key:** the provider is replaced by a stub whose every call throws `ProviderError("not_configured")`, so the app can start and show a clear error (see [deployment.md](deployment.md)).
- **Tests** (`*.test.ts` next to each adapter) use mocked SDK clients and check the exact request sent, text streaming, and the error mapping. No test calls a real API.
- **Manual real-call checks** (they need keys in `.env` and cost a few cents): `pnpm --filter @app/api smoke:chat` streams one short reply from the chat model and prints the model, time to first token and total time; `pnpm --filter @app/api layer2:check merged-header wrapped-cells` runs layer 2 on fixtures. Results are recorded in [table-extraction.md](table-extraction.md). On 2026-12-13, `claude-opus-5-5` streamed its first token in 640 ms (773 ms total).

## Choosing providers

`CHAT_PROVIDER` (anthropic, openai, gemini) and `EMBEDDING_PROVIDER` (openai, gemini) are independent. Models default per provider (`config/index.ts`): `claude-opus-5-5`, `gpt-6.3-astra`, `gemini-3.5-flash-lite` for chat; `text-embedding-3-small`, `gemini-embedding-2` for embeddings. Vision follows the chat provider and model unless `VISION_PROVIDER`/`VISION_MODEL` are set. With only `GEMINI_API_KEY` set and no provider named, everything defaults to Gemini. The older `LLM_PROVIDER`/`LLM_MODEL` names still work; an old `LLM_MODEL` isn't carried over to a different `CHAT_PROVIDER`. A model id that obviously belongs to another vendor (a `claude-` model with `CHAT_PROVIDER=gemini`) is a startup error that names the variable.

Gate 1's cutoff depends on the embedding model, so it has a default per model (`SIMILARITY_CUTOFFS`), each picked from `pnpm eval --sweep` data. `SIMILARITY_CUTOFF` overrides it; a model with no default requires it.

### Gemini model choice (checked 2026-12-13)

On Google's pricing page (aistudio.google.com/docs/pricing), `gemini-3.5-flash-lite`, `gemini-3.8-flash` and `gemini-embedding-2` all have a free tier ("Free of charge"). `gemini-3.5-flash-lite`'s model page lists inputs "Text, Image, Video, Audio, and PDF", so it also does vision. The default is `gemini-3.5-flash-lite`, not the newer `gemini-3.8-flash`: in a real-key probe, `gemini-3.8-flash` first returned 503 "currently experiencing high demand", then took 28–64 s per three-word reply (it thinks by default, ~220 thought tokens), while `gemini-3.5-flash-lite` replied in under 1 s. Free-tier rate limits aren't published on the docs pages (they show per project in AI Studio).

### Gemini free tier and privacy

Google's Gemini API terms (aistudio.google.com/docs/terms, effective March 23, 2026) say that for unpaid services Google uses submitted content "to provide, improve, and develop Google products", that "human reviewers may read, annotate, and process your API input and output", and "Do not submit sensitive, confidential, or personal information to the Unpaid Services." For paid services, Google says it doesn't use prompts or responses to improve its products. **A free Gemini key is for trying the app with sample documents. Use a paid key for real documents.**

## Rules

- **Use only features every provider has:** plain system and user messages, streaming text, image input. No vendor-only citation, file-storage or tool features, because the grounding check in [answers-and-citations.md](answers-and-citations.md) must work everywhere.
- **No silent fallback.** If the provider errors or times out, the user sees an error. The app never falls back to a different, weaker way of answering.
- **Embeddings record their model.** Vectors from different models can't be compared, so search only uses documents embedded with the configured model; others are flagged on the Documents page to be re-processed ([data-lifecycle.md](data-lifecycle.md)). The vector column dimension follows `EMBEDDING_DIMS`.
- **Privacy:** document text and page images go to whichever providers are configured. The README names them and links their data policies.

## Adding a provider

1. Add `apps/api/src/providers/<name>.ts` implementing the interfaces.
2. Register it in `providers/index.ts` and add its key to the env schema and `.env.example`.
3. Run the eval set on it and add its numbers to the README.

## Real end-to-end check (2026-12-13)

Through the running app container (`docker compose up`), with Anthropic for chat and vision and OpenAI for embeddings:

- **Chat:** `claude-opus-5-5` streams; first token 640 ms (smoke script above).
- **Upload to `ready`:** `two-page-table.pdf` and `merged-header.pdf` were both `ready` and current about 5 s after upload. That includes one real vision call for the merged-header page, whose transcription passed the number check (16 numbers, none invented or dropped).
- **Embeddings:** all 6 chunks embedded with `text-embedding-3-small`, `embedding_dims = 1536`, and `vector_dims(embedding) = 1536`. `chunks_embedding_hnsw_1536` exists.
- **Similarity query** (real question embeddings, scoped to the user's current versions, raw cosine similarity):

| Question | Top chunk | Similarity |
|---|---|---|
| What was Enterprise revenue in 2025? | merged-header p1, table | 0.588 |
| How many people worked in the public sector segment in 2024? | merged-header p1, table | 0.586 |
| Which items are in the long inventory list? | two-page-table p1, table | 0.314 |
| What is the capital of France? (unrelated) | merged-header p1, table | 0.098 |

The unrelated question scores far below the related ones, which is what gate 1's cutoff will rely on. The cutoff itself comes from `pnpm eval --sweep`, not from these four numbers.

- **Before credit was added**, every embedding call returned `429` with type `insufficient_quota` and code `credit_balance_exhausted`. Uploads failed at the embedding stage with "the account has no remaining credit or quota", as designed.

## Connection failures

A request that gets no HTTP response (the SDK's `APIConnectionError`, or its timeout subclass) is not reported as a bare "API error". It says "Couldn't reach OpenAI (network error)…" or "OpenAI didn't respond in time…" (the same for Anthropic). Log lines for a failed upload or question carry `provider`, `cause` (the error class) and `status`, never the vendor's message text.
