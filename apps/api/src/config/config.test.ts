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

  it("needs VISION_MODEL when the vision provider differs", () => {
    expect(() => loadConfig({ ...base, VISION_PROVIDER: "openai" })).toThrow(ConfigError);
    expect(loadConfig({ ...base, VISION_PROVIDER: "openai", VISION_MODEL: "some-vision-model" }).vision.model).toBe(
      "some-vision-model",
    );
  });
});
