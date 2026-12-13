import type { Config, ProviderName } from "../config";
import { AnthropicChatProvider } from "./anthropic";
import { OpenAIChatProvider, OpenAIEmbeddingProvider } from "./openai";
import { ProviderError, type ChatProvider, type EmbeddingProvider, type Msg } from "./types";

export * from "./types";

export interface Providers {
  chat: ChatProvider;
  vision: ChatProvider;
  embedding: EmbeddingProvider;
}

function missingKey(provider: ProviderName): ProviderError {
  const envVar = provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
  return new ProviderError("not_configured", provider, `${envVar} is not set, so ${provider} can't be used.`);
}

/** Stands in for a provider whose key is missing: every call is a clear error. */
class UnconfiguredChat implements ChatProvider {
  constructor(
    readonly name: ProviderName,
    readonly model: string,
  ) {}
  // eslint-disable-next-line require-yield -- throws before yielding, by design
  async *streamAnswer(_input: { system: string; messages: Msg[]; maxTokens: number }): AsyncIterable<string> {
    throw missingKey(this.name);
  }
  transcribePage(_input: { image: Buffer; pageText: string }): Promise<string> {
    return Promise.reject(missingKey(this.name));
  }
}

class UnconfiguredEmbedding implements EmbeddingProvider {
  constructor(
    readonly name: ProviderName,
    readonly model: string,
    readonly dims: number,
  ) {}
  embed(_texts: string[]): Promise<number[][]> {
    return Promise.reject(missingKey(this.name));
  }
}

function chatFor(config: Config, provider: ProviderName, model: string): ChatProvider {
  if (provider === "anthropic") {
    const key = config.keys.anthropic;
    return key ? AnthropicChatProvider.fromKey(key, model) : new UnconfiguredChat(provider, model);
  }
  const key = config.keys.openai;
  return key ? OpenAIChatProvider.fromKey(key, model) : new UnconfiguredChat(provider, model);
}

export function createProviders(config: Config): Providers {
  const { model, dims } = config.embedding;
  const key = config.keys.openai;
  return {
    chat: chatFor(config, config.llm.provider, config.llm.model),
    vision: chatFor(config, config.vision.provider, config.vision.model),
    embedding: key
      ? OpenAIEmbeddingProvider.fromKey(key, model, dims)
      : new UnconfiguredEmbedding(config.embedding.provider, model, dims),
  };
}

/** False for the stand-in used when a provider's key is missing. */
export function isConfigured(provider: ChatProvider | EmbeddingProvider): boolean {
  return !(provider instanceof UnconfiguredChat || provider instanceof UnconfiguredEmbedding);
}
