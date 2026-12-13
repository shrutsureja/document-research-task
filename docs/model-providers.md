# Model providers

The app isn't tied to one AI vendor. Every model call goes through a small interface, and the provider is chosen in env.

## Interfaces

```ts
interface ChatProvider {
  streamAnswer(input: { system: string; messages: Msg[]; maxTokens: number }): AsyncIterable<string>;
  transcribePage?(input: { image: Buffer; pageText: string }): Promise<string>; // vision-capable only
}

interface EmbeddingProvider {
  readonly model: string;
  readonly dims: number;
  embed(texts: string[]): Promise<number[][]>;
}
```

## Adapters

| Provider | Chat | Vision | Embeddings | Status |
|---|---|---|---|---|
| Anthropic | yes | yes | no (pair with OpenAI or Gemini embeddings) | build first |
| OpenAI | yes | yes | yes | build first |
| Gemini | yes | yes | yes | if time allows |

Each adapter is one file in `apps/api/src/providers/` and uses that vendor's official SDK.

## Rules

- **Use only features every provider has:** plain system and user messages, streaming text, image input. No vendor-only citation, file-storage or tool features, because the grounding check in [answers-and-citations.md](answers-and-citations.md) must work everywhere.
- **No silent fallback.** If the provider errors or times out, the user sees an error. The app never falls back to a different, weaker way of answering.
- **Embeddings record their model.** Changing `EMBEDDING_MODEL` means running `pnpm reindex`. The vector column dimension follows the configured model.
- **Privacy:** document text and page images go to whichever providers are configured. The README names them and links their data policies.

## Adding a provider

1. Add `apps/api/src/providers/<name>.ts` implementing the interfaces.
2. Register it in `providers/index.ts` and add its key to the env schema and `.env.example`.
3. Run the eval set on it and add its numbers to the README.
