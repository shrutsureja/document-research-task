import Anthropic from "@anthropic-ai/sdk";
import {
  imageMediaType,
  pageTextBlock,
  connectionMessage,
  upstreamMessage,
  ProviderError,
  TRANSCRIBE_MAX_TOKENS,
  TRANSCRIBE_SYSTEM,
  type ChatProvider,
  type Msg,
} from "./types";

/** The part of the SDK client this adapter uses; tests pass a mock. */
export type AnthropicClient = Pick<Anthropic, "messages">;

const NAME = "anthropic";

/**
 * Chat and vision through the official Anthropic SDK (messages.stream). Anthropic has no
 * embeddings API, so pair it with another embedding provider.
 *
 * Thinking is left at the model default (adaptive on claude-opus-5-5); only text deltas
 * are streamed. Refusals and truncation are errors, never partial answers. No server-side
 * model fallback is enabled, because the app never silently changes how it answers.
 */
export class AnthropicChatProvider implements ChatProvider {
  readonly name = NAME;

  constructor(
    private readonly client: AnthropicClient,
    readonly model: string,
  ) {}

  static fromKey(apiKey: string, model: string): AnthropicChatProvider {
    return new AnthropicChatProvider(new Anthropic({ apiKey, maxRetries: 2 }), model);
  }

  async *streamAnswer(input: { system: string; messages: Msg[]; maxTokens: number }): AsyncIterable<string> {
    try {
      const stream = this.client.messages.stream({
        model: this.model,
        max_tokens: input.maxTokens,
        system: input.system,
        messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
      });
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield event.delta.text;
        }
      }
      const final = await stream.finalMessage();
      checkStop(final.stop_reason);
    } catch (err: unknown) {
      throw toProviderError(err);
    }
  }

  async transcribePage(input: { image: Buffer; pageText: string }): Promise<string> {
    try {
      const stream = this.client.messages.stream({
        model: this.model,
        max_tokens: TRANSCRIBE_MAX_TOKENS,
        system: TRANSCRIBE_SYSTEM,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: { type: "base64", media_type: imageMediaType(input.image), data: input.image.toString("base64") },
              },
              { type: "text", text: pageTextBlock(input.pageText) },
            ],
          },
        ],
      });
      const final = await stream.finalMessage();
      checkStop(final.stop_reason);
      return final.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("")
        .trim();
    } catch (err: unknown) {
      throw toProviderError(err);
    }
  }
}

function checkStop(stopReason: string | null): void {
  if (stopReason === "refusal") throw new ProviderError("refused", NAME, "The model declined to answer.");
  if (stopReason === "max_tokens") throw new ProviderError("truncated", NAME, "The model's reply was cut off.");
}

function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof Anthropic.APIConnectionError) {
    return new ProviderError(
      "upstream",
      NAME,
      connectionMessage("Anthropic", err instanceof Anthropic.APIConnectionTimeoutError),
      { cause: err },
    );
  }
  if (err instanceof Anthropic.APIError) {
    return new ProviderError("upstream", NAME, upstreamMessage("Anthropic", "ANTHROPIC_API_KEY", err.status), { cause: err });
  }
  return new ProviderError("upstream", NAME, "Anthropic request failed.", { cause: err });
}
