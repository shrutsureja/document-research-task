import { describe, expect, it } from "vitest";
import { loadConfig } from "../config";
import { AnthropicChatProvider } from "./anthropic";
import { createProviders } from "./index";
import { OpenAIChatProvider, OpenAIEmbeddingProvider } from "./openai";

const base = { DATABASE_URL: "postgres://x/y", SESSION_SECRET: "s".repeat(32) };

describe("createProviders", () => {
  it("without keys, every call is a not_configured error (no fallback)", async () => {
    const p = createProviders(loadConfig(base));
    const it = p.chat.streamAnswer({ system: "", messages: [], maxTokens: 1 })[Symbol.asyncIterator]();
    await expect(it.next()).rejects.toMatchObject({ code: "not_configured", provider: "anthropic" });
    await expect(p.embedding.embed(["a"])).rejects.toMatchObject({ code: "not_configured", provider: "openai" });
  });

  it("builds the configured adapters when keys are present", () => {
    const p = createProviders(
      loadConfig({ ...base, ANTHROPIC_API_KEY: "test-a", OPENAI_API_KEY: "test-o", VISION_PROVIDER: "openai", VISION_MODEL: "v" }),
    );
    expect(p.chat).toBeInstanceOf(AnthropicChatProvider);
    expect(p.chat.model).toBe("claude-opus-5-5");
    expect(p.vision).toBeInstanceOf(OpenAIChatProvider);
    expect(p.embedding).toBeInstanceOf(OpenAIEmbeddingProvider);
    expect(p.embedding.dims).toBe(1536);
  });
});
