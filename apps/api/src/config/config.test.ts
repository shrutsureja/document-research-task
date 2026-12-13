import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, missingProviderKeys } from "./index";

const base = {
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  SESSION_SECRET: "x".repeat(32),
};

describe("loadConfig", () => {
  it("applies defaults", () => {
    const c = loadConfig(base);
    expect(c.port).toBe(8080);
    expect(c.llm).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
    expect(c.vision).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
    expect(c.embedding).toEqual({ provider: "openai", model: "text-embedding-3-small", dims: 1536 });
    expect(c.cookieSecure).toBe(false);
  });

  it("secure cookies by default in production, overridable", () => {
    expect(loadConfig({ ...base, NODE_ENV: "production" }).cookieSecure).toBe(true);
    expect(loadConfig({ ...base, NODE_ENV: "production", COOKIE_SECURE: "false" }).cookieSecure).toBe(false);
  });

  it("rejects a missing database URL and a short session secret with clear messages", () => {
    try {
      loadConfig({ SESSION_SECRET: "short" });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const issues = (err as ConfigError).issues.join("\n");
      expect(issues).toContain("DATABASE_URL");
      expect(issues).toContain("SESSION_SECRET");
    }
  });

  it("treats empty keys as missing and reports which providers lack one", () => {
    const c = loadConfig({ ...base, ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "test-openai-key" });
    expect(c.keys.anthropic).toBeUndefined();
    expect(missingProviderKeys(c)).toEqual(["anthropic"]);
  });

  it("a different vision provider gets that provider's default model unless VISION_MODEL is set", () => {
    expect(loadConfig({ ...base, VISION_PROVIDER: "openai" }).vision).toEqual({ provider: "openai", model: "gpt-6.3-astra" });
    expect(loadConfig({ ...base, VISION_PROVIDER: "openai", VISION_MODEL: "some-vision-model" }).vision.model).toBe(
      "some-vision-model",
    );
  });

  it("CHAT_PROVIDER and LLM_PROVIDER both work; each provider has its default model", () => {
    expect(loadConfig({ ...base, CHAT_PROVIDER: "gemini" }).llm).toEqual({ provider: "gemini", model: "gemini-3.5-flash-lite" });
    expect(loadConfig({ ...base, LLM_PROVIDER: "openai", LLM_MODEL: "m" }).llm).toEqual({ provider: "openai", model: "m" });
    expect(loadConfig({ ...base, CHAT_PROVIDER: "anthropic", LLM_PROVIDER: "openai" }).llm.provider).toBe("anthropic");
  });

  it("with only a Gemini key, chat, vision and embeddings default to Gemini", () => {
    const c = loadConfig({ ...base, GEMINI_API_KEY: "test-gemini-key" });
    expect(c.answer.similarityCutoff).toBe(0.6);
    expect(c.llm.provider).toBe("gemini");
    expect(c.vision.provider).toBe("gemini");
    expect(c.embedding).toEqual({ provider: "gemini", model: "gemini-embedding-2", dims: 1536 });
    expect(missingProviderKeys(c)).toEqual([]);
  });

  it("chat and embedding providers are independent: Claude for chat, Gemini for embeddings", () => {
    const c = loadConfig({ ...base, CHAT_PROVIDER: "anthropic", EMBEDDING_PROVIDER: "gemini", SIMILARITY_CUTOFF: "0.3" });
    expect(c.llm.provider).toBe("anthropic");
    expect(c.embedding.provider).toBe("gemini");
    expect(missingProviderKeys(c)).toEqual(["anthropic", "gemini"]);
  });

  it("an old LLM_MODEL doesn't carry over to a different CHAT_PROVIDER; a model of another vendor is an error", () => {
    const c = loadConfig({ ...base, LLM_PROVIDER: "anthropic", LLM_MODEL: "claude-opus-5-5", CHAT_PROVIDER: "gemini", EMBEDDING_PROVIDER: "openai" });
    expect(c.llm).toEqual({ provider: "gemini", model: "gemini-3.5-flash-lite" });
    expect(() => loadConfig({ ...base, CHAT_PROVIDER: "gemini", CHAT_MODEL: "claude-opus-5-5" })).toThrow(/is an anthropic model/);
    expect(() =>
      loadConfig({ ...base, EMBEDDING_PROVIDER: "gemini", EMBEDDING_MODEL: "text-embedding-3-small" }),
    ).toThrow(/EMBEDDING_MODEL/);
  });

  it("the cutoff defaults per embedding model; an unknown model needs SIMILARITY_CUTOFF", () => {
    expect(loadConfig(base).answer.similarityCutoff).toBe(0.2);
    expect(loadConfig({ ...base, SIMILARITY_CUTOFF: "0.35" }).answer.similarityCutoff).toBe(0.35);
    expect(() => loadConfig({ ...base, EMBEDDING_MODEL: "some-new-model" })).toThrow(/SIMILARITY_CUTOFF/);
  });
});
