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
