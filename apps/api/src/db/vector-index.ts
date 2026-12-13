import type { Logger } from "../logger";
import { getPool } from "./pool";

/**
 * The HNSW index for the configured embedding dimension. The chunks.embedding column has
 * no fixed dimension (it follows EMBEDDING_MODEL), so the index is a partial expression
 * index per dimension: search must filter `embedding_dims = n` and order by
 * `embedding::vector(n) <=> query` to use it. Created on startup if missing.
 *
 * pgvector's HNSW supports up to 2000 dimensions for `vector`; above that search still
 * works, but without the index (exact scan).
 */
export const HNSW_MAX_DIMS = 2000;

export function vectorIndexName(dims: number): string {
  return `chunks_embedding_hnsw_${dims}`;
}

export async function ensureVectorIndex(dims: number, log: Logger): Promise<void> {
  // DDL can't take parameters; dims is a validated integer, so it is safe to inline.
  if (!Number.isInteger(dims) || dims < 1) throw new Error("embedding dims must be a positive integer");
  if (dims > HNSW_MAX_DIMS) {
    log.warn({ dims }, "embedding dimension too large for an HNSW index; search will scan");
    return;
  }
  await getPool().query(
    `CREATE INDEX IF NOT EXISTS ${vectorIndexName(dims)} ON chunks
       USING hnsw ((embedding::vector(${dims})) vector_cosine_ops)
       WHERE embedding_dims = ${dims}`,
  );
}
