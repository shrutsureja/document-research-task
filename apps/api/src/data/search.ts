import { getPool } from "../db/pool";

/**
 * Retrieval over the user's current versions only (search joins through
 * documents.current_version_id), optionally limited to a chat's scoped documents.
 * Every hit carries its raw cosine similarity to the query, which gate 1 thresholds.
 */
export interface SearchHit {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionNo: number;
  pageNo: number;
  kind: "text" | "table";
  content: string;
  similarity: number;
}

export interface SearchInput {
  /** The query embedding. */
  vector: number[];
  /** Restrict to these documents; undefined means all the user's documents. */
  documentIds: string[] | undefined;
  limit: number;
  /** The configured embedding model: chunks embedded with another model aren't comparable. */
  embeddingModel: string;
}

function toVectorLiteral(vector: number[]): string {
  if (vector.length === 0 || vector.some((x) => !Number.isFinite(x))) throw new Error("invalid query vector");
  return `[${vector.join(",")}]`;
}

const HIT_COLUMNS = `c.id AS "chunkId", d.id AS "documentId", d.title AS "documentTitle", v.version_no AS "versionNo",
  c.page_no AS "pageNo", c.kind, c.content`;

const CURRENT_CHUNKS = `chunks c
  JOIN documents d ON d.current_version_id = c.version_id AND d.user_id = c.user_id
  JOIN document_versions v ON v.id = c.version_id AND v.user_id = c.user_id`;

/** Nearest chunks by cosine distance. The dimension filter matches the HNSW partial index. */
export async function vectorSearch(userId: string, input: SearchInput): Promise<SearchHit[]> {
  const dims = input.vector.length;
  // vector(n) needs a literal n; dims comes from the array length, an integer.
  const { rows } = await getPool().query<SearchHit>(
    `SELECT ${HIT_COLUMNS}, 1 - (c.embedding::vector(${dims}) <=> $2::vector(${dims})) AS similarity
       FROM ${CURRENT_CHUNKS}
      WHERE c.user_id = $1 AND c.embedding_dims = ${dims}
        AND v.embedding_model = $5 AND c.embedding_model = $5
        AND ($3::uuid[] IS NULL OR d.id = ANY($3::uuid[]))
      ORDER BY c.embedding::vector(${dims}) <=> $2::vector(${dims})
      LIMIT $4`,
    [userId, toVectorLiteral(input.vector), input.documentIds ?? null, input.limit, input.embeddingModel],
  );
  return rows.map((r) => ({ ...r, similarity: Number(r.similarity) }));
}

/**
 * Builds an OR full-text query from the question's words, numbers and codes. Only
 * [a-z0-9] runs survive, so nothing the user types can change the tsquery syntax.
 */
export function keywordQuery(text: string): string | undefined {
  const tokens = [...new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? [])].filter(
    (t) => t.length >= 2 || /\d/.test(t),
  );
  return tokens.length === 0 ? undefined : tokens.join(" | ");
}

/**
 * Keyword matches (catches codes, names and exact numbers), ranked by ts_rank. Each hit
 * still gets its raw cosine similarity to the query vector, so gate 1 treats both kinds
 * of hit the same way.
 */
export async function keywordSearch(userId: string, input: SearchInput & { text: string }): Promise<SearchHit[]> {
  const query = keywordQuery(input.text);
  if (!query) return [];
  const dims = input.vector.length;
  const { rows } = await getPool().query<SearchHit>(
    `SELECT ${HIT_COLUMNS},
            CASE WHEN c.embedding_dims = ${dims}
                 THEN 1 - (c.embedding::vector(${dims}) <=> $2::vector(${dims})) ELSE 0 END AS similarity
       FROM ${CURRENT_CHUNKS}
      WHERE c.user_id = $1 AND c.tsv @@ to_tsquery('english', $5)
        AND v.embedding_model = $6 AND c.embedding_model = $6
        AND ($3::uuid[] IS NULL OR d.id = ANY($3::uuid[]))
      ORDER BY ts_rank(c.tsv, to_tsquery('english', $5)) DESC
      LIMIT $4`,
    [userId, toVectorLiteral(input.vector), input.documentIds ?? null, input.limit, query, input.embeddingModel],
  );
  return rows.map((r) => ({ ...r, similarity: Number(r.similarity) }));
}

/**
 * Of the scoped documents with a ready current version: how many there are, and how many
 * are searchable now (embedded with the configured model).
 */
export async function countSearchableDocuments(
  userId: string,
  documentIds: string[] | undefined,
  embeddingModel: string,
): Promise<{ ready: number; searchable: number }> {
  const { rows } = await getPool().query<{ ready: string; searchable: string }>(
    `SELECT count(*) AS ready, count(*) FILTER (WHERE v.embedding_model = $3) AS searchable
       FROM documents d JOIN document_versions v ON v.id = d.current_version_id AND v.user_id = d.user_id
      WHERE d.user_id = $1 AND ($2::uuid[] IS NULL OR d.id = ANY($2::uuid[]))`,
    [userId, documentIds ?? null, embeddingModel],
  );
  return { ready: Number(rows[0]?.ready ?? 0), searchable: Number(rows[0]?.searchable ?? 0) };
}
