import OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";
import { OpenAIChatProvider, OpenAIEmbeddingProvider, type OpenAIClient } from "./openai";
import { ProviderError, providerErrorLog } from "./types";

type CreateParams = Record<string, unknown>;

function streamOf(events: Array<Record<string, unknown>>): AsyncIterable<Record<string, unknown>> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const e of events) yield e;
    },
  };
}

function mockResponses(result: unknown): { client: OpenAIClient; calls: CreateParams[] } {
  const calls: CreateParams[] = [];
  const create = vi.fn((params: CreateParams) => {
    calls.push(params);
    if (result instanceof Error) return Promise.reject(result);
    return Promise.resolve(result);
  });
  return { client: { responses: { create }, embeddings: { create: vi.fn() } } as unknown as OpenAIClient, calls };
}

async function collect(it: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const s of it) out.push(s);
  return out;
}

const input = { system: "SYSTEM", messages: [{ role: "user" as const, content: "Q?" }], maxTokens: 500 };

describe("OpenAIChatProvider", () => {
  it("streams output_text deltas and sends instructions, input, max_output_tokens, store:false", async () => {
    const { client, calls } = mockResponses(
      streamOf([
        { type: "response.created" },
        { type: "response.output_text.delta", delta: "Hi" },
        { type: "response.output_text.delta", delta: " [S1]" },
        { type: "response.completed" },
      ]),
    );
    const out = await collect(new OpenAIChatProvider(client, "some-model").streamAnswer(input));
    expect(out).toEqual(["Hi", " [S1]"]);
    expect(calls[0]).toEqual({
      model: "some-model",
      instructions: "SYSTEM",
      input: [{ role: "user", content: "Q?" }],
      max_output_tokens: 500,
      store: false,
      stream: true,
    });
  });

  it.each([
    ["response.refusal.delta", "refused"],
    ["response.incomplete", "truncated"],
    ["response.failed", "upstream"],
    ["error", "upstream"],
  ])("event %s is a ProviderError(%s)", async (type, code) => {
    const { client } = mockResponses(streamOf([{ type: "response.output_text.delta", delta: "x" }, { type }]));
    await expect(collect(new OpenAIChatProvider(client, "m").streamAnswer(input))).rejects.toMatchObject({ code });
  });

  it("SDK errors become ProviderError('upstream')", async () => {
    const { client } = mockResponses(new OpenAI.APIError(500, undefined, "boom", new Headers()));
    const err: unknown = await collect(new OpenAIChatProvider(client, "m").streamAnswer(input)).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe("upstream");
  });

  it("an exhausted balance says so instead of 'try again later'", async () => {
    const quota = new OpenAI.APIError(
      429,
      { type: "insufficient_quota", code: "credit_balance_exhausted", message: "raw vendor text" },
      "raw vendor text",
      new Headers(),
    );
    const client = { embeddings: { create: vi.fn().mockRejectedValue(quota) } } as unknown as OpenAIClient;
    const err: unknown = await new OpenAIEmbeddingProvider(client, "m", 3).embed(["a"]).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "upstream", message: expect.stringMatching(/no remaining credit or quota/) as unknown });
    expect((err as Error).message).not.toContain("raw vendor text");
  });

  it.each([
    [new OpenAI.APIConnectionError({ message: "socket hang up" }), /Couldn't reach OpenAI \(network error\)/],
    [new OpenAI.APIConnectionTimeoutError(), /OpenAI didn't respond in time/],
  ])("a request with no response says it couldn't connect, not a bare 'API error'", async (cause, message) => {
    const client = { embeddings: { create: vi.fn().mockRejectedValue(cause) } } as unknown as OpenAIClient;
    const err: unknown = await new OpenAIEmbeddingProvider(client, "m", 3).embed(["a"]).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "upstream", message: expect.stringMatching(message) as unknown });
    expect(providerErrorLog(err)).toEqual({ provider: "openai", cause: cause.constructor.name, status: undefined });
  });

  it.each([
    [429, /rate limit or quota exceeded \(429\)/],
    [401, /rejected the API key \(401\)\. Check OPENAI_API_KEY/],
  ])("status %i gets a readable message", async (status, message) => {
    const { client } = mockResponses(new OpenAI.APIError(status, undefined, "raw vendor text", new Headers()));
    const err: unknown = await collect(new OpenAIChatProvider(client, "m").streamAnswer(input)).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ code: "upstream", message: expect.stringMatching(message) as unknown });
    expect((err as Error).message).not.toContain("raw vendor text");
  });

  it("transcribePage sends a data-URL image and returns output_text", async () => {
    const { client, calls } = mockResponses({ status: "completed", output: [], output_text: " | a |\n" });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const out = await new OpenAIChatProvider(client, "m").transcribePage({ image: jpeg, pageText: "a" });
    expect(out).toBe("| a |");
    const content = (calls[0]?.input as Array<{ content: Array<Record<string, unknown>> }>)[0]?.content ?? [];
    expect(content[0]?.type).toBe("input_image");
    expect(String(content[0]?.image_url).startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(calls[0]?.store).toBe(false);
  });

  it("transcribePage treats a refusal as an error", async () => {
    const { client } = mockResponses({
      status: "completed",
      output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }],
      output_text: "",
    });
    await expect(
      new OpenAIChatProvider(client, "m").transcribePage({ image: Buffer.from([1]), pageText: "" }),
    ).rejects.toMatchObject({ code: "refused" });
  });
});

describe("OpenAIEmbeddingProvider", () => {
  function mockEmbeddings(dims: number): { client: OpenAIClient; create: ReturnType<typeof vi.fn> } {
    const create = vi.fn((params: { input: string[] }) =>
      Promise.resolve({
        // Returned out of order on purpose: the adapter must sort by index.
        data: params.input
          .map((_t, index) => ({ index, embedding: Array<number>(dims).fill(index) }))
          .reverse(),
      }),
    );
    return { client: { responses: {}, embeddings: { create } } as unknown as OpenAIClient, create };
  }

  it("batches requests and keeps input order", async () => {
    const { client, create } = mockEmbeddings(3);
    const texts = Array.from({ length: 300 }, (_, i) => `t${i}`);
    const out = await new OpenAIEmbeddingProvider(client, "text-embedding-3-small", 3).embed(texts);
    expect(create).toHaveBeenCalledTimes(2);
    expect(out).toHaveLength(300);
    expect(out[0]).toEqual([0, 0, 0]);
    expect(out[255]).toEqual([255, 255, 255]);
    expect(out[256]).toEqual([0, 0, 0]);
    expect(create.mock.calls[0]?.[0]).toMatchObject({ model: "text-embedding-3-small", dimensions: 3 });
  });

  it("rejects vectors of the wrong dimension", async () => {
    const { client } = mockEmbeddings(2);
    await expect(new OpenAIEmbeddingProvider(client, "m", 3).embed(["a"])).rejects.toMatchObject({
      code: "upstream",
    });
  });
});
