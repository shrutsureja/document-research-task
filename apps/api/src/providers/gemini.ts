import { ApiError, GoogleGenAI } from "@google/genai";
import { BACKGROUND_RETRY, googleRetryDelayMs, INTERACTIVE_RETRY, withRetry, type RetryDecision } from "./retry";
import {
  connectionMessage,
  imageMediaType,
  pageTextBlock,
  ProviderError,
  TRANSCRIBE_MAX_TOKENS,
  TRANSCRIBE_SYSTEM,
  upstreamMessage,
  type ChatProvider,
  type EmbeddingProvider,
  type EmbedPurpose,
  type Msg,
} from "./types";

/** The part of the SDK client these adapters use; tests pass a mock. */
export type GeminiClient = Pick<GoogleGenAI, "models">;

const NAME = "gemini";
const KEY_VAR = "GEMINI_API_KEY";
/** Inputs per embedContent request. The docs give no limit; 100 matches batchEmbedContents. */
const EMBED_BATCH = 100;

/** The SDK's own retries are off: retries happen here, so they're the same everywhere and tested. */
function client(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 1 } } });
}

/** Finish reasons that mean the model or its filters refused. */
const REFUSED = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "LANGUAGE"]);

interface Chunk {
  text?: string;
  candidates?: Array<{ finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
}

/** Throws for a blocked prompt or a refusal/truncation finish reason in a response chunk. */
function checkChunk(chunk: Chunk): void {
  if (chunk.promptFeedback?.blockReason) throw new ProviderError("refused", NAME, "The model declined to answer.");
  const reason = chunk.candidates?.[0]?.finishReason;
  if (reason === "MAX_TOKENS") throw new ProviderError("truncated", NAME, "The model's reply was cut off.");
  if (reason !== undefined && REFUSED.has(reason)) throw new ProviderError("refused", NAME, "The model declined to answer.");
}

/**
 * Chat and vision through Google's official Gen AI SDK (`generateContentStream`). Messages
 * map to `user` / `model` turns; the system prompt goes in `systemInstruction`.
 */
export class GeminiChatProvider implements ChatProvider {
  readonly name = NAME;

  constructor(
    private readonly client: GeminiClient,
    readonly model: string,
  ) {}

  static fromKey(apiKey: string, model: string): GeminiChatProvider {
    return new GeminiChatProvider(client(apiKey), model);
  }

  async *streamAnswer(input: { system: string; messages: Msg[]; maxTokens: number }): AsyncIterable<string> {
    try {
      // Only opening the stream is retried: once text has been shown, a retry would repeat it.
      const stream = await withRetry(
        () =>
          this.client.models.generateContentStream({
            model: this.model,
            contents: input.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
            config: { systemInstruction: input.system, maxOutputTokens: input.maxTokens },
          }),
        retryable,
        INTERACTIVE_RETRY,
      );
      for await (const chunk of stream) {
        const text = chunk.text;
        if (text) yield text;
        checkChunk(chunk);
      }
    } catch (err: unknown) {
      throw toProviderError(err);
    }
  }

  async transcribePage(input: { image: Buffer; pageText: string }): Promise<string> {
    try {
      const res = await withRetry(
        () =>
          this.client.models.generateContent({
            model: this.model,
            contents: [
              {
                role: "user",
                parts: [
                  { inlineData: { mimeType: imageMediaType(input.image), data: input.image.toString("base64") } },
                  { text: pageTextBlock(input.pageText) },
                ],
              },
            ],
            config: { systemInstruction: TRANSCRIBE_SYSTEM, maxOutputTokens: TRANSCRIBE_MAX_TOKENS },
          }),
        retryable,
        BACKGROUND_RETRY,
      );
      checkChunk(res);
      return (res.text ?? "").trim();
    } catch (err: unknown) {
      throw toProviderError(err);
    }
  }
}

/**
 * Embeddings with `outputDimensionality` set to the configured size. Gemini's embedding
 * model takes no task type: queries and documents are told apart by a text prefix, as its
 * docs describe. Vectors are normalised to unit length (cosine doesn't need it; it keeps
 * them comparable whatever the model returns).
 */
export class GeminiEmbeddingProvider implements EmbeddingProvider {
  readonly name = NAME;

  constructor(
    private readonly client: GeminiClient,
    readonly model: string,
    readonly dims: number,
  ) {}

  static fromKey(apiKey: string, model: string, dims: number): GeminiEmbeddingProvider {
    return new GeminiEmbeddingProvider(client(apiKey), model, dims);
  }

  async embed(texts: string[], purpose: EmbedPurpose = "document"): Promise<number[][]> {
    const out: number[][] = [];
    try {
      for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        const batch = texts.slice(i, i + EMBED_BATCH);
        const res = await withRetry(
          () =>
            this.client.models.embedContent({
              model: this.model,
              // One Content per text, so each gets its own embedding (not one aggregate).
              contents: batch.map((t) => ({ role: "user", parts: [{ text: withPrefix(t, purpose) }] })),
              config: { outputDimensionality: this.dims },
            }),
          retryable,
          purpose === "query" ? INTERACTIVE_RETRY : BACKGROUND_RETRY,
        );
        const vectors = (res.embeddings ?? []).map((e) => e.values ?? []);
        if (vectors.length !== batch.length || vectors.some((v) => v.length !== this.dims)) {
          throw new ProviderError("upstream", NAME, "Gemini returned embeddings of an unexpected shape.");
        }
        out.push(...vectors.map(unit));
      }
    } catch (err: unknown) {
      throw toProviderError(err);
    }
    return out;
  }
}

/** The task prefixes from Gemini's embeddings guide. */
export function withPrefix(text: string, purpose: EmbedPurpose): string {
  return purpose === "query" ? `task: search result | query: ${text}` : `title: none | text: ${text}`;
}

function unit(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return norm === 0 ? v : v.map((x) => x / norm);
}

function statusOf(err: unknown): number | undefined {
  return err instanceof ApiError ? err.status : undefined;
}

/** 429 and 503 are retried, honouring the RetryInfo delay when the error carries one. */
export function retryable(err: unknown): RetryDecision {
  const status = statusOf(err);
  if (status !== 429 && status !== 503) return { retry: false };
  const delayMs = err instanceof Error ? googleRetryDelayMs(err.message) : undefined;
  return delayMs === undefined ? { retry: true } : { retry: true, delayMs };
}

function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof ApiError) {
    if (err.status === 503) {
      return new ProviderError("upstream", NAME, "Gemini is overloaded right now (503). Try again in a minute.", { cause: err });
    }
    return new ProviderError("upstream", NAME, upstreamMessage("Gemini", KEY_VAR, err.status), { cause: err });
  }
  if (err instanceof TypeError) {
    // fetch() throws TypeError when no HTTP response arrives.
    return new ProviderError("upstream", NAME, connectionMessage("Gemini", false), { cause: err });
  }
  return new ProviderError("upstream", NAME, "Gemini request failed.", { cause: err });
}
