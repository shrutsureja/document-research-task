import { failReembed, finishReembed, listChunks } from "../data/versions";
import type { Logger } from "../logger";
import { ProviderError, providerErrorLog, type EmbeddingProvider } from "../providers/types";
import { embedChunks } from "./pipeline";

/**
 * Re-embeds a version's stored chunks with the configured embedding model, for a document
 * processed under another one (docs/model-providers.md). Nothing is re-parsed. The version
 * stays out of search until every chunk is done, then switches in one update. Runs after
 * `claimReembed` marked it running.
 */
export async function reembedVersion(
  userId: string,
  versionId: string,
  embedding: EmbeddingProvider,
  log: Logger,
): Promise<void> {
  const started = Date.now();
  try {
    const chunks = await listChunks(userId, versionId);
    await embedChunks(userId, versionId, chunks, embedding);
    await finishReembed(userId, versionId, embedding.model);
    log.info({ versionId, chunks: chunks.length, ms: Date.now() - started }, "re-embedded");
  } catch (err: unknown) {
    log.warn({ versionId, ...providerErrorLog(err) }, "re-embed failed");
    const message = err instanceof ProviderError ? err.message : "Re-processing failed. Try again.";
    await failReembed(userId, versionId, message);
  }
}
