// Test doubles for the provider interfaces. No network.
import { createHash } from "node:crypto";
import type { ChatProvider, EmbeddingProvider, Msg } from "../src/providers/types";

export class FakeEmbedding implements EmbeddingProvider {
  readonly name = "fake";
  readonly model = "fake-embed";
  calls = 0;
  constructor(readonly dims = 8) {}
  embed(texts: string[]): Promise<number[][]> {
    this.calls++;
    return Promise.resolve(
      texts.map((t) => {
        const h = createHash("sha256").update(t).digest();
        return Array.from({ length: this.dims }, (_, i) => ((h[i % h.length] ?? 0) - 128) / 128);
      }),
    );
  }
}

/** A vision provider whose transcription is computed from the page's text layer. */
export class FakeVision implements ChatProvider {
  readonly name = "fake";
  readonly model = "fake-vision";
  readonly pagesSeen: string[] = [];
  constructor(private readonly reply: (pageText: string) => string | Error) {}
  // eslint-disable-next-line require-yield -- not used by ingestion
  async *streamAnswer(_input: { system: string; messages: Msg[]; maxTokens: number }): AsyncIterable<string> {
    throw new Error("not used");
  }
  transcribePage(input: { image: Buffer; pageText: string }): Promise<string> {
    this.pagesSeen.push(input.pageText);
    const out = this.reply(input.pageText);
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
  }
}

export const fakeRender = (_bytes: Uint8Array, pageNo: number): Promise<Buffer> =>
  Promise.resolve(Buffer.from(`png-${pageNo}`));

/**
 * Bag-of-words embedding: texts sharing words get a high cosine similarity, unrelated
 * texts a low one. Enough to test search, scope and gate 1 without a real model.
 */
export class BowEmbedding implements EmbeddingProvider {
  readonly name = "fake";
  readonly model: string = "fake-bow";
  readonly seen: string[][] = [];
  constructor(readonly dims = 1024) {}
  embed(texts: string[]): Promise<number[][]> {
    this.seen.push(texts);
    return Promise.resolve(
      texts.map((t) => {
        const v = Array.from({ length: this.dims }, () => 0);
        for (const w of t.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
          if (w.length < 3 && !/\d/.test(w)) continue;
          const h = createHash("sha256").update(w).digest();
          const i = h.readUInt16BE(0) % (this.dims - 1);
          v[i] = (v[i] ?? 0) + 1;
        }
        v[this.dims - 1] = (v[this.dims - 1] ?? 0) + 0.01; // never a zero vector
        const norm = Math.hypot(...v);
        return v.map((x) => x / norm);
      }),
    );
  }
}

/** The labelled sources in an answer prompt's last user message. */
export function promptSources(messages: Msg[]): Map<string, string> {
  const last = messages.at(-1)?.content ?? "";
  const out = new Map<string, string>();
  for (const m of last.matchAll(/<source id="(S\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/g)) out.set(m[1] ?? "", m[2] ?? "");
  return out;
}

export interface ChatCall {
  system: string;
  messages: Msg[];
}

/**
 * A chat provider driven by test functions: one for the follow-up rewrite, one for the
 * answer (given the call, so it can cite the labels it was sent). Streams in two pieces.
 */
export class ScriptedChat implements ChatProvider {
  readonly name = "fake";
  readonly model = "fake-chat";
  readonly calls: ChatCall[] = [];
  constructor(
    readonly rewriteSystem: string,
    public rewrite: (call: ChatCall) => string | Error,
    public answer: (call: ChatCall) => string | Error,
  ) {}
  async *streamAnswer(input: { system: string; messages: Msg[]; maxTokens: number }): AsyncIterable<string> {
    const call = { system: input.system, messages: input.messages.map((m) => ({ ...m })) };
    this.calls.push(call);
    const out = input.system === this.rewriteSystem ? this.rewrite(call) : this.answer(call);
    if (out instanceof Error) throw out;
    const mid = Math.floor(out.length / 2);
    yield out.slice(0, mid);
    yield out.slice(mid);
  }
}
