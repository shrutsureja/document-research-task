import { keywordSearch, vectorSearch, type SearchHit } from "../data/search";
import { ProviderError, type EmbeddingProvider } from "../providers/types";

/**
 * Search for one question (docs/answers-and-citations.md, step 1): vector matches plus a
 * few keyword matches, for every query given (the rewritten and the original question of
 * a follow-up), merged by chunk with each chunk's best raw cosine similarity.
 */
export const VECTOR_K = 8;
export const KEYWORD_K = 4;
/** Sources sent to the model: the best vector matches, then keyword-only hits. */
export const MAX_VECTOR_SOURCES = 6;
export const MAX_KEYWORD_SOURCES = 2;

export interface Retrieval {
  hits: SearchHit[];
  /** Best raw cosine similarity over everything found: what gate 1 compares to the cutoff. */
  bestSimilarity: number;
}

export async function retrieve(
  userId: string,
  queries: string[],
  documentIds: string[] | undefined,
  embedding: EmbeddingProvider,
): Promise<Retrieval> {
  const unique = [...new Set(queries.map((q) => q.trim()).filter((q) => q !== ""))];
  const vectors = await embedding.embed(unique, "query");
  if (vectors.length !== unique.length) {
    throw new ProviderError("upstream", embedding.name, "The embedding provider returned the wrong number of vectors.");
  }
  const byVector = new Map<string, SearchHit>();
  const byKeyword = new Map<string, SearchHit>();
  const keep = (map: Map<string, SearchHit>, hit: SearchHit): void => {
    const prev = map.get(hit.chunkId);
    if (!prev || hit.similarity > prev.similarity) map.set(hit.chunkId, hit);
  };
  for (const [i, text] of unique.entries()) {
    const vector = vectors[i] ?? [];
    for (const hit of await vectorSearch(userId, { vector, documentIds, limit: VECTOR_K, embeddingModel: embedding.model })) keep(byVector, hit);
    for (const hit of await keywordSearch(userId, { vector, documentIds, limit: KEYWORD_K, text, embeddingModel: embedding.model })) keep(byKeyword, hit);
  }
  const vectorHits = [...byVector.values()].sort((a, b) => b.similarity - a.similarity).slice(0, MAX_VECTOR_SOURCES);
  const chosen = new Set(vectorHits.map((h) => h.chunkId));
  const keywordHits = [...byKeyword.values()]
    .filter((h) => !chosen.has(h.chunkId))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, MAX_KEYWORD_SOURCES);
  const all = [...byVector.values(), ...byKeyword.values()];
  return {
    hits: [...vectorHits, ...keywordHits],
    bestSimilarity: all.length === 0 ? 0 : Math.max(...all.map((h) => h.similarity)),
  };
}
