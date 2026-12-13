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
  embed(texts: string[]): Promise<number[][]>;
}
```

Every failure is a `ProviderError` with a code: `not_configured` (no key), `refused` (the model declined), `truncated` (hit the token limit), `upstream` (API or network error). A refusal or a truncated reply is never passed on as an answer.

Error messages are safe to show users: they never contain the key or the vendor's raw error text. `upstreamMessage` in `types.ts` turns 401/403 into "rejected the API key… check `<KEY_VAR>`" and 429 into "rate limit or quota exceeded… check the account's usage and billing". A 429 whose error type is `insufficient_quota` (an empty balance, which retrying won't fix) says "the account has no remaining credit or quota" instead. Upload failures show these messages on the document.

## Adapters

| Provider | Chat | Vision | Embeddings | Status |
|---|---|---|---|---|
| Anthropic | yes | yes | no (pair with OpenAI or Gemini embeddings) | build first |
| OpenAI | yes | yes | yes | build first |
| Gemini | yes | yes | yes | if time allows |

Each adapter is one file in `apps/api/src/providers/` and uses that vendor's official SDK. `providers/index.ts` builds them from config.

- **Anthropic** (`anthropic.ts`, `@anthropic-ai/sdk`): `messages.stream`, streaming only `text_delta` events. Thinking is left at the model default (adaptive on `claude-opus-5-5`). The SDK's server-side refusal fallback (retrying a refused request on another model) is deliberately **not** enabled: it would silently change which model answered. A refusal becomes `ProviderError("refused")`.
- **OpenAI** (`openai.ts`, `openai`): the Responses API with `stream: true`, streaming `response.output_text.delta`; refusal, incomplete and failed events become errors. Requests set `store: false` so OpenAI doesn't keep them as stored responses. Embeddings go in batches of 256, are re-ordered by index, and their dimension is checked against `EMBEDDING_DIMS`.
- **Missing key:** the provider is replaced by a stub whose every call throws `ProviderError("not_configured")`, so the app can start and show a clear error (see [deployment.md](deployment.md)).
- **Tests** (`*.test.ts` next to each adapter) use mocked SDK clients and check the exact request sent, text streaming, and the error mapping. No test calls a real API.
- **Manual real-call checks** (they need keys in `.env` and cost a few cents): `pnpm --filter @app/api smoke:chat` streams one short reply from the chat model and prints the model, time to first token and total time; `pnpm --filter @app/api layer2:check merged-header wrapped-cells` runs layer 2 on fixtures. Results are recorded in [table-extraction.md](table-extraction.md). On 2026-12-13, `claude-opus-5-5` streamed its first token in 640 ms (773 ms total).

## Rules

- **Use only features every provider has:** plain system and user messages, streaming text, image input. No vendor-only citation, file-storage or tool features, because the grounding check in [answers-and-citations.md](answers-and-citations.md) must work everywhere.
- **No silent fallback.** If the provider errors or times out, the user sees an error. The app never falls back to a different, weaker way of answering.
- **Embeddings record their model.** Changing `EMBEDDING_MODEL` means running `pnpm reindex`. The vector column dimension follows the configured model.
- **Privacy:** document text and page images go to whichever providers are configured. The README names them and links their data policies.

## Adding a provider

1. Add `apps/api/src/providers/<name>.ts` implementing the interfaces.
2. Register it in `providers/index.ts` and add its key to the env schema and `.env.example`.
3. Run the eval set on it and add its numbers to the README.

## Real end-to-end check (2026-12-13)

- **Chat (Anthropic):** works; see the smoke numbers above.
- **Embeddings (OpenAI):** with `OPENAI_API_KEY` set, uploads through the running app reach the embedding stage and then fail with `upstream`. The OpenAI API answers `429`, type `insufficient_quota`, code `credit_balance_exhausted`: the account has no credit. End-to-end embedding with a real key is still unverified. The similarity query and the HNSW index are tested with a fake embedding provider (`ingest/ingest.int.test.ts`).
