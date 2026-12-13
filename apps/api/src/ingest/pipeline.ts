import type { Logger } from "../logger";
import {
  completeVersion,
  failVersion,
  getVersionFile,
  insertChunks,
  savePage,
  setChunkEmbeddings,
  setVersionEmbeddingModel,
  setVersionProgress,
  VersionGoneError,
} from "../data/versions";
import { isConfigured } from "../providers";
import { ProviderError, providerErrorLog, type ChatProvider, type EmbeddingProvider } from "../providers/types";
import { chunkDocument, type PageBlocks } from "./chunker";
import { processPdfPage, type RenderPage } from "./layer2";
import { parseMarkdownBlocks } from "./markdown-blocks";
import { extractPages, PdfReadError } from "./pdf-pages";
import { detectDocument } from "./tables/detect";

/**
 * Processes one queued version end to end (docs/table-extraction.md):
 * pages -> layer 1 -> layer 2 where needed -> chunks -> embeddings -> ready (and swap).
 * Progress (stage, pages done / total) is written as it goes. Any failure marks the
 * version failed with a stable code and a message the user can read.
 */
export interface IngestDeps {
  vision: ChatProvider;
  embedding: EmbeddingProvider;
  renderPage: RenderPage;
  log: Logger;
}

/** Embedding batch size per provider call (the OpenAI adapter splits further if needed). */
export const EMBED_BATCH = 128;

export class IngestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "IngestError";
  }
}

async function readPdf(userId: string, versionId: string, bytes: Buffer, deps: IngestDeps): Promise<PageBlocks[]> {
  const pages = await extractPages(bytes);
  if (pages.length === 0) throw new IngestError("no_text", "The PDF has no pages.");
  await setVersionProgress(userId, versionId, { pageCount: pages.length, pagesDone: 0 });
  const layouts = detectDocument(pages);
  const out: PageBlocks[] = [];
  let unreadable: { code: string; message: string } | undefined;
  for (const [i, page] of pages.entries()) {
    const layout = layouts[i];
    if (!layout) continue;
    const result = await processPdfPage({
      pdfBytes: bytes,
      page,
      layout,
      vision: deps.vision,
      renderPage: deps.renderPage,
      log: deps.log,
    });
    if (result.layer2 === "unreadable" && unreadable === undefined) {
      unreadable = {
        code: typeof result.detail?.errorCode === "string" ? result.detail.errorCode : "error",
        message: typeof result.detail?.message === "string" ? result.detail.message : "",
      };
    }
    await savePage(userId, versionId, {
      pageNo: page.pageNo,
      text: result.layer1Markdown,
      transcription: result.transcription,
      tableConfidence: result.tableConfidence,
      layer2: result.layer2,
      layer2Detail: result.detail,
    });
    out.push({ pageNo: page.pageNo, blocks: result.blocks });
    await setVersionProgress(userId, versionId, { pagesDone: i + 1 });
  }
  if (out.every((p) => p.blocks.length === 0)) {
    // Nothing readable at all: tell the user why instead of storing an empty document.
    if (unreadable) {
      throw new IngestError(
        unreadable.code,
        `This PDF is scanned and needs the vision model to read it, which failed: ${unreadable.message}`,
      );
    }
    throw new IngestError("no_text", "No text could be found in this file.");
  }
  return out;
}

async function readText(userId: string, versionId: string, bytes: Buffer, markdown: boolean): Promise<PageBlocks[]> {
  const text = bytes.toString("utf8");
  if (text.trim() === "") throw new IngestError("no_text", "The file is empty.");
  await setVersionProgress(userId, versionId, { pageCount: 1, pagesDone: 0 });
  const blocks = markdown ? parseMarkdownBlocks(text) : [{ kind: "text" as const, text }];
  await savePage(userId, versionId, {
    pageNo: 1,
    text,
    transcription: null,
    tableConfidence: null,
    layer2: null,
    layer2Detail: null,
  });
  await setVersionProgress(userId, versionId, { pagesDone: 1 });
  return [{ pageNo: 1, blocks }];
}

export async function embedChunks(
  userId: string,
  versionId: string,
  chunks: Array<{ ordinal: number; content: string }>,
  embedding: EmbeddingProvider,
): Promise<void> {
  for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
    const batch = chunks.slice(i, i + EMBED_BATCH);
    const vectors = await embedding.embed(batch.map((c) => c.content));
    if (vectors.length !== batch.length) {
      throw new ProviderError("upstream", embedding.name, "The embedding provider returned the wrong number of vectors.");
    }
    await setChunkEmbeddings(
      userId,
      versionId,
      embedding.model,
      batch.map((c, k) => ({ ordinal: c.ordinal, embedding: vectors[k] ?? [] })),
    );
  }
}

function toFailure(err: unknown): { code: string; message: string } {
  if (err instanceof IngestError) return { code: err.code, message: err.message };
  if (err instanceof ProviderError) return { code: err.code, message: err.message };
  if (err instanceof PdfReadError) return { code: err.code === "encrypted" ? "encrypted" : "unreadable", message: err.message };
  return { code: "internal", message: "Processing failed." };
}

export async function processVersion(userId: string, versionId: string, deps: IngestDeps): Promise<void> {
  const log = deps.log.child({ versionId });
  const started = Date.now();
  try {
    // Fail before any page work (and any vision spend) if the document can't be embedded.
    if (!isConfigured(deps.embedding)) await deps.embedding.embed([]);
    const file = await getVersionFile(userId, versionId);
    if (!file) throw new VersionGoneError();
    const pages =
      file.mimeType === "application/pdf"
        ? await readPdf(userId, versionId, file.bytes, deps)
        : await readText(userId, versionId, file.bytes, file.mimeType === "text/markdown");

    const chunks = chunkDocument(pages).map((c, ordinal) => ({ ...c, ordinal }));
    await insertChunks(userId, versionId, chunks);
    await setVersionProgress(userId, versionId, { stage: "embedding" });
    await embedChunks(userId, versionId, chunks, deps.embedding);
    await setVersionEmbeddingModel(userId, versionId, deps.embedding.model);
    await completeVersion(userId, versionId);
    log.info({ pages: pages.length, chunks: chunks.length, ms: Date.now() - started }, "version ready");
  } catch (err: unknown) {
    if (err instanceof VersionGoneError) {
      log.info("version deleted while processing; stopped");
      return;
    }
    const failure = toFailure(err);
    if (failure.code === "internal") log.error({ err }, "ingestion failed");
    else log.warn({ code: failure.code, ...providerErrorLog(err) }, "ingestion failed");
    await failVersion(userId, versionId, failure.code, failure.message);
  }
}
