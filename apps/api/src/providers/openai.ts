import OpenAI from "openai";
import {
  imageMediaType,
  pageTextBlock,
  connectionMessage,
  upstreamMessage,
  ProviderError,
  TRANSCRIBE_MAX_TOKENS,
  TRANSCRIBE_SYSTEM,
  type ChatProvider,
  type EmbeddingProvider,
  type Msg,
} from "./types";

/** The parts of the SDK client these adapters use; tests pass a mock. */
export type OpenAIClient = Pick<OpenAI, "responses" | "embeddings">;

const NAME = "openai";
/** OpenAI accepts up to 2048 inputs per embeddings request; smaller batches keep requests modest. */
const EMBED_BATCH = 256;

/**
 * Chat and vision through the official OpenAI SDK (Responses API, streamed).
 * `store: false` so OpenAI doesn't keep the conversation as a stored response.
 */
export class OpenAIChatProvider implements ChatProvider {
  readonly name = NAME;

  constructor(
    private readonly client: OpenAIClient,
    readonly model: string,
  ) {}

  static fromKey(apiKey: string, model: string): OpenAIChatProvider {
    return new OpenAIChatProvider(new OpenAI({ apiKey, maxRetries: 2 }), model);
  }

  async *streamAnswer(input: { system: string; messages: Msg[]; maxTokens: number }): AsyncIterable<string> {
    try {
      const stream = await this.client.responses.create({
        model: this.model,
        instructions: input.system,
        input: input.messages.map((m) => ({ role: m.role, content: m.content })),
        max_output_tokens: input.maxTokens,
        store: false,
        stream: true,
      });
      for await (const event of stream) {
        switch (event.type) {
          case "response.output_text.delta":
            yield event.delta;
            break;
          case "response.refusal.delta":
          case "response.refusal.done":
            throw new ProviderError("refused", NAME, "The model declined to answer.");
          case "response.incomplete":
            throw new ProviderError("truncated", NAME, "The model's reply was cut off.");
          case "response.failed":
          case "error":
            throw new ProviderError("upstream", NAME, "OpenAI reported an error while answering.");
          default:
            break;
        }
      }
    } catch (err: unknown) {
      throw toProviderError(err);
    }
  }

  async transcribePage(input: { image: Buffer; pageText: string }): Promise<string> {
    try {
      const response = await this.client.responses.create({
        model: this.model,
        instructions: TRANSCRIBE_SYSTEM,
        input: [
          {
            role: "user",
            content: [
              {
                type: "input_image",
                detail: "high",
                image_url: `data:${imageMediaType(input.image)};base64,${input.image.toString("base64")}`,
              },
              { type: "input_text", text: pageTextBlock(input.pageText) },
            ],
          },
        ],
        max_output_tokens: TRANSCRIBE_MAX_TOKENS,
        store: false,
      });
      if (response.status === "incomplete") {
        throw new ProviderError("truncated", NAME, "The transcription was cut off.");
      }
      const refused = response.output.some(
        (item) => item.type === "message" && item.content.some((part) => part.type === "refusal"),
      );
      if (refused) throw new ProviderError("refused", NAME, "The model declined to transcribe the page.");
      return response.output_text.trim();
    } catch (err: unknown) {
      throw toProviderError(err);
    }
  }
}

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  readonly name = NAME;

  constructor(
    private readonly client: OpenAIClient,
    readonly model: string,
    readonly dims: number,
  ) {}

  static fromKey(apiKey: string, model: string, dims: number): OpenAIEmbeddingProvider {
    return new OpenAIEmbeddingProvider(new OpenAI({ apiKey, maxRetries: 2 }), model, dims);
  }

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    try {
      for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        const batch = texts.slice(i, i + EMBED_BATCH);
        const res = await this.client.embeddings.create({
          model: this.model,
          input: batch,
          dimensions: this.dims,
          encoding_format: "float",
        });
        const vectors = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
        if (vectors.length !== batch.length || vectors.some((v) => v.length !== this.dims)) {
          throw new ProviderError("upstream", NAME, "OpenAI returned embeddings of an unexpected shape.");
        }
        out.push(...vectors);
      }
    } catch (err: unknown) {
      throw toProviderError(err);
    }
    return out;
  }
}

function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof OpenAI.APIConnectionError) {
    return new ProviderError("upstream", NAME, connectionMessage("OpenAI", err instanceof OpenAI.APIConnectionTimeoutError), {
      cause: err,
    });
  }
  if (err instanceof OpenAI.APIError) {
    return new ProviderError("upstream", NAME, upstreamMessage("OpenAI", "OPENAI_API_KEY", err.status, err.type), { cause: err });
  }
  return new ProviderError("upstream", NAME, "OpenAI request failed.", { cause: err });
}
