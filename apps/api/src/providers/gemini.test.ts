import { ApiError } from "@google/genai";
import { describe, expect, it, vi } from "vitest";
import { GeminiChatProvider, GeminiEmbeddingProvider, retryable, withPrefix, type GeminiClient } from "./gemini";
import { ProviderError } from "./types";

type Params = Record<string, unknown>;

function streamOf(chunks: Array<Record<string, unknown>>): AsyncGenerator<Record<string, unknown>> {
  return (async function* () {
    for (const c of chunks) yield c;
  })();
}

function mock(models: Record<string, (p: Params) => unknown>): { client: GeminiClient; calls: Params[] } {
  const calls: Params[] = [];
  const wrapped = Object.fromEntries(
    Object.entries(models).map(([k, fn]) => [
      k,
      vi.fn((p: Params) => {
        calls.push(p);
        return fn(p);
      }),
    ]),
  );
  return { client: { models: wrapped } as unknown as GeminiClient, calls };
}

async function collect(it: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const s of it) out.push(s);
  return out;
}

const input = {
  system: "SYSTEM",
  messages: [
    { role: "user" as const, content: "Q1" },
    { role: "assistant" as const, content: "A1" },
    { role: "user" as const, content: "Q2" },
  ],
  maxTokens: 500,
};

const apiError = (status: number, message = "x"): ApiError => new ApiError({ status, message });

describe("GeminiChatProvider", () => {
  it("streams text, maps assistant turns to 'model', and sends the system prompt as systemInstruction", async () => {
    const { client, calls } = mock({
      generateContentStream: () =>
        Promise.resolve(streamOf([{ text: "Hi" }, { text: " [S1]", candidates: [{ finishReason: "STOP" }] }])),
    });
    expect(await collect(new GeminiChatProvider(client, "gemini-x").streamAnswer(input))).toEqual(["Hi", " [S1]"]);
    expect(calls[0]).toEqual({
      model: "gemini-x",
      contents: [
        { role: "user", parts: [{ text: "Q1" }] },
        { role: "model", parts: [{ text: "A1" }] },
        { role: "user", parts: [{ text: "Q2" }] },
      ],
      config: { systemInstruction: "SYSTEM", maxOutputTokens: 500 },
    });
  });

  it.each([
    [{ candidates: [{ finishReason: "MAX_TOKENS" }] }, "truncated"],
    [{ candidates: [{ finishReason: "SAFETY" }] }, "refused"],
    [{ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }, "refused"],
  ])("a chunk %j is a ProviderError %s, never a partial answer", async (chunk, code) => {
    const { client } = mock({ generateContentStream: () => Promise.resolve(streamOf([chunk])) });
    await expect(collect(new GeminiChatProvider(client, "m").streamAnswer(input))).rejects.toMatchObject({ code });
  });

  it("a rejected key is a clear error naming GEMINI_API_KEY", async () => {
    const { client } = mock({ generateContentStream: () => Promise.reject(apiError(403)) });
    const err: unknown = await collect(new GeminiChatProvider(client, "m").streamAnswer(input)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).message).toContain("GEMINI_API_KEY");
  });

  it("sends the page image inline with the text layer for transcription", async () => {
    const { client, calls } = mock({ generateContent: () => Promise.resolve({ text: " | a | b |\n" }) });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const out = await new GeminiChatProvider(client, "m").transcribePage({ image: png, pageText: "a b" });
    expect(out).toBe("| a | b |");
    const contents = calls[0]?.contents as Array<{ parts: Array<Record<string, unknown>> }>;
    expect(contents[0]?.parts[0]).toEqual({ inlineData: { mimeType: "image/png", data: png.toString("base64") } });
    expect(String(contents[0]?.parts[1]?.text)).toContain("<page_text>");
  });
});

describe("GeminiEmbeddingProvider", () => {
  it("asks for the configured dimension, one Content per text with the document prefix, and returns unit vectors", async () => {
    const { client, calls } = mock({
      embedContent: (p) => {
        const n = (p.contents as unknown[]).length;
        return Promise.resolve({ embeddings: Array.from({ length: n }, () => ({ values: [3, 4, 0] })) });
      },
    });
    const out = await new GeminiEmbeddingProvider(client, "gemini-embedding-2", 3).embed(["a", "b"]);
    expect(out).toEqual([
      [0.6, 0.8, 0],
      [0.6, 0.8, 0],
    ]);
    expect(calls[0]).toEqual({
      model: "gemini-embedding-2",
      contents: [
        { role: "user", parts: [{ text: "title: none | text: a" }] },
        { role: "user", parts: [{ text: "title: none | text: b" }] },
      ],
      config: { outputDimensionality: 3 },
    });
  });

  it("uses the query prefix for questions, and batches 100 texts per request", async () => {
    const { client, calls } = mock({
      embedContent: (p) =>
        Promise.resolve({ embeddings: (p.contents as unknown[]).map(() => ({ values: [1, 0] })) }),
    });
    const e = new GeminiEmbeddingProvider(client, "m", 2);
    await e.embed(["q"], "query");
    expect(calls[0]?.contents).toEqual([{ role: "user", parts: [{ text: withPrefix("q", "query") }] }]);
    expect(withPrefix("q", "query")).toBe("task: search result | query: q");
    await e.embed(Array.from({ length: 250 }, (_, i) => `t${i}`));
    expect(calls.slice(1).map((c) => (c.contents as unknown[]).length)).toEqual([100, 100, 50]);
  });

  it("rejects vectors of the wrong size", async () => {
    const { client } = mock({ embedContent: () => Promise.resolve({ embeddings: [{ values: [1, 2] }] }) });
    await expect(new GeminiEmbeddingProvider(client, "m", 3).embed(["a"])).rejects.toMatchObject({ code: "upstream" });
  });
});

describe("retryable", () => {
  it("retries 429 and 503 only, with the RetryInfo delay when given", () => {
    expect(retryable(apiError(429, '{"retryDelay":"12s"}'))).toEqual({ retry: true, delayMs: 12_000 });
    expect(retryable(apiError(503))).toEqual({ retry: true });
    expect(retryable(apiError(400))).toEqual({ retry: false });
    expect(retryable(apiError(403))).toEqual({ retry: false });
    expect(retryable(new Error("x"))).toEqual({ retry: false });
  });
});
