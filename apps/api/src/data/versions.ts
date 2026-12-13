import { getPool, withTransaction } from "../db/pool";

/**
 * Document versions, pages and chunks as ingestion writes them. Every function takes
 * userId first and filters on it. The two worker queue functions in ingest-queue.ts are
 * the documented exception (they find work across users, then call these with its userId).
 */
export type VersionStatus = "queued" | "processing" | "ready" | "failed";
export type VersionStage = "reading" | "embedding";
export type Layer2Result = "accepted" | "rejected" | "unavailable" | "scan" | "unreadable";

export interface NewUpload {
  title: string;
  fileName: string;
  mimeType: string;
  bytes: Buffer;
  sha256: Buffer;
}

export interface VersionStatusRow {
  id: string;
  versionNo: number;
  status: VersionStatus;
  stage: VersionStage | null;
  fileName: string;
  byteSize: number;
  pageCount: number | null;
  pagesDone: number;
  errorCode: string | null;
  error: string | null;
  createdAt: Date;
}

export interface DocumentWithStatus {
  id: string;
  title: string;
  currentVersionId: string | null;
  createdAt: Date;
  /** The newest version: the one being processed, or the current one. */
  latest: VersionStatusRow | null;
}

const VERSION_COLUMNS = `v.id, v.version_no AS "versionNo", v.status, v.stage, v.file_name AS "fileName",
  v.byte_size AS "byteSize", v.page_count AS "pageCount", v.pages_done AS "pagesDone",
  v.error_code AS "errorCode", v.error, v.created_at AS "createdAt"`;

/** Creates a document and its first version, queued for ingestion, in one transaction. */
export async function createUploadedDocument(
  userId: string,
  upload: NewUpload,
): Promise<{ documentId: string; versionId: string }> {
  return withTransaction(async (client) => {
    const doc = await client.query<{ id: string }>(
      "INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id",
      [userId, upload.title],
    );
    const documentId = doc.rows[0]?.id;
    if (!documentId) throw new Error("insert returned no row");
    const ver = await client.query<{ id: string }>(
      `INSERT INTO document_versions (document_id, user_id, version_no, file_name, mime_type, byte_size, sha256, file_bytes)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7) RETURNING id`,
      [documentId, userId, upload.fileName, upload.mimeType, upload.bytes.length, upload.sha256, upload.bytes],
    );
    const versionId = ver.rows[0]?.id;
    if (!versionId) throw new Error("insert returned no row");
    return { documentId, versionId };
  });
}

function toStatus(row: Record<string, unknown>): DocumentWithStatus {
  const latest = row.latest as (Omit<VersionStatusRow, "createdAt"> & { createdAt: string }) | null;
  return {
    id: row.id as string,
    title: row.title as string,
    currentVersionId: row.currentVersionId as string | null,
    createdAt: row.createdAt as Date,
    latest: latest ? { ...latest, createdAt: new Date(latest.createdAt) } : null,
  };
}

const DOCUMENT_WITH_LATEST = `
  SELECT d.id, d.title, d.current_version_id AS "currentVersionId", d.created_at AS "createdAt",
         (SELECT row_to_json(x) FROM (SELECT ${VERSION_COLUMNS} FROM document_versions v
            WHERE v.document_id = d.id AND v.user_id = d.user_id
            ORDER BY v.version_no DESC LIMIT 1) x) AS latest
    FROM documents d`;

export async function listDocumentsWithStatus(userId: string): Promise<DocumentWithStatus[]> {
  const { rows } = await getPool().query<Record<string, unknown>>(
    `${DOCUMENT_WITH_LATEST} WHERE d.user_id = $1 ORDER BY d.created_at DESC`,
    [userId],
  );
  return rows.map(toStatus);
}

export async function getDocumentWithStatus(userId: string, documentId: string): Promise<DocumentWithStatus | undefined> {
  const { rows } = await getPool().query<Record<string, unknown>>(
    `${DOCUMENT_WITH_LATEST} WHERE d.user_id = $1 AND d.id = $2`,
    [userId, documentId],
  );
  const row = rows[0];
  return row ? toStatus(row) : undefined;
}

export interface VersionFile {
  documentId: string;
  fileName: string;
  mimeType: string;
  bytes: Buffer;
}

export async function getVersionFile(userId: string, versionId: string): Promise<VersionFile | undefined> {
  const { rows } = await getPool().query<VersionFile>(
    `SELECT document_id AS "documentId", file_name AS "fileName", mime_type AS "mimeType", file_bytes AS bytes
       FROM document_versions WHERE user_id = $1 AND id = $2`,
    [userId, versionId],
  );
  return rows[0];
}

/** Thrown when a version disappears mid-processing (the user deleted it). */
export class VersionGoneError extends Error {
  constructor() {
    super("version no longer exists");
    this.name = "VersionGoneError";
  }
}

export async function setVersionProgress(
  userId: string,
  versionId: string,
  progress: { stage?: VersionStage; pageCount?: number; pagesDone?: number },
): Promise<void> {
  const { rowCount } = await getPool().query(
    `UPDATE document_versions
        SET stage = COALESCE($3, stage), page_count = COALESCE($4, page_count),
            pages_done = COALESCE($5, pages_done), updated_at = now()
      WHERE user_id = $1 AND id = $2 AND status = 'processing'`,
    [userId, versionId, progress.stage ?? null, progress.pageCount ?? null, progress.pagesDone ?? null],
  );
  if (rowCount === 0) throw new VersionGoneError();
}

export interface PageRecord {
  pageNo: number;
  /** Layer 1 output: the text layer with tables as markdown. */
  text: string;
  /** Layer 2 output, when there is one. */
  transcription: string | null;
  /** Lowest layer 1 table confidence on the page, null when it has no table. */
  tableConfidence: number | null;
  layer2: Layer2Result | null;
  layer2Detail: Record<string, unknown> | null;
}

export async function savePage(userId: string, versionId: string, page: PageRecord): Promise<void> {
  await getPool().query(
    `INSERT INTO pages (version_id, user_id, page_no, text, transcription, table_confidence, layer2, layer2_detail)
     VALUES ($2, $1, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (version_id, page_no) DO UPDATE
       SET text = EXCLUDED.text, transcription = EXCLUDED.transcription,
           table_confidence = EXCLUDED.table_confidence, layer2 = EXCLUDED.layer2, layer2_detail = EXCLUDED.layer2_detail`,
    [
      userId,
      versionId,
      page.pageNo,
      page.text,
      page.transcription,
      page.tableConfidence,
      page.layer2,
      page.layer2Detail === null ? null : JSON.stringify(page.layer2Detail),
    ],
  );
}

export async function listPages(userId: string, versionId: string): Promise<PageRecord[]> {
  const { rows } = await getPool().query<PageRecord>(
    `SELECT page_no AS "pageNo", text, transcription, table_confidence AS "tableConfidence",
            layer2, layer2_detail AS "layer2Detail"
       FROM pages WHERE user_id = $1 AND version_id = $2 ORDER BY page_no`,
    [userId, versionId],
  );
  return rows;
}

export interface ChunkRecord {
  ordinal: number;
  pageNo: number;
  kind: "text" | "table";
  content: string;
}

/** Inserts chunks without embeddings; ordinals are their reading order. */
export async function insertChunks(userId: string, versionId: string, chunks: ChunkRecord[]): Promise<void> {
  if (chunks.length === 0) return;
  await getPool().query(
    `INSERT INTO chunks (user_id, version_id, ordinal, page_no, kind, content)
     SELECT $1, $2, * FROM unnest($3::int[], $4::int[], $5::text[], $6::text[])`,
    [
      userId,
      versionId,
      chunks.map((c) => c.ordinal),
      chunks.map((c) => c.pageNo),
      chunks.map((c) => c.kind),
      chunks.map((c) => c.content),
    ],
  );
}

export async function listChunks(userId: string, versionId: string): Promise<Array<ChunkRecord & { embeddingDims: number | null; embeddingModel: string | null }>> {
  const { rows } = await getPool().query<ChunkRecord & { embeddingDims: number | null; embeddingModel: string | null }>(
    `SELECT ordinal, page_no AS "pageNo", kind, content, embedding_dims AS "embeddingDims", embedding_model AS "embeddingModel"
       FROM chunks WHERE user_id = $1 AND version_id = $2 ORDER BY ordinal`,
    [userId, versionId],
  );
  return rows;
}

/** Stores embeddings for chunks by ordinal, recording the model and dimension. */
export async function setChunkEmbeddings(
  userId: string,
  versionId: string,
  model: string,
  embeddings: Array<{ ordinal: number; embedding: number[] }>,
): Promise<void> {
  if (embeddings.length === 0) return;
  const dims = embeddings[0]?.embedding.length ?? 0;
  if (embeddings.some((e) => e.embedding.length !== dims || e.embedding.some((x) => !Number.isFinite(x)))) {
    throw new Error("embeddings must be finite and share one dimension");
  }
  await getPool().query(
    `UPDATE chunks c SET embedding = v.e::vector, embedding_model = $3, embedding_dims = $4
       FROM unnest($5::int[], $6::text[]) AS v(ordinal, e)
      WHERE c.user_id = $1 AND c.version_id = $2 AND c.ordinal = v.ordinal`,
    [
      userId,
      versionId,
      model,
      dims,
      embeddings.map((e) => e.ordinal),
      embeddings.map((e) => `[${e.embedding.join(",")}]`),
    ],
  );
}

export async function failVersion(userId: string, versionId: string, code: string, message: string): Promise<void> {
  await getPool().query(
    `UPDATE document_versions SET status = 'failed', stage = NULL, error_code = $3, error = $4, updated_at = now()
      WHERE user_id = $1 AND id = $2`,
    [userId, versionId, code, message],
  );
}

/**
 * Marks a version ready and makes it the document's current version, in one transaction.
 * The previous current version is deleted, which removes its file bytes, pages and chunks
 * by cascade (docs/data-lifecycle.md). Search joins through current_version_id, so the
 * swap is atomic for readers.
 */
export async function completeVersion(userId: string, versionId: string): Promise<void> {
  await withTransaction(async (client) => {
    const ver = await client.query<{ documentId: string }>(
      `UPDATE document_versions SET status = 'ready', stage = NULL, updated_at = now()
        WHERE user_id = $1 AND id = $2 AND status = 'processing' RETURNING document_id AS "documentId"`,
      [userId, versionId],
    );
    const documentId = ver.rows[0]?.documentId;
    if (!documentId) throw new VersionGoneError();
    const doc = await client.query<{ old: string | null }>(
      `SELECT current_version_id AS old FROM documents WHERE user_id = $1 AND id = $2 FOR UPDATE`,
      [userId, documentId],
    );
    const old = doc.rows[0]?.old ?? null;
    await client.query(
      "UPDATE documents SET current_version_id = $3, updated_at = now() WHERE user_id = $1 AND id = $2",
      [userId, documentId, versionId],
    );
    if (old !== null && old !== versionId) {
      await client.query("DELETE FROM document_versions WHERE user_id = $1 AND id = $2", [userId, old]);
    }
  });
}

export interface PageSummaryRow {
  pageNo: number;
  tableConfidence: number | null;
  layer2: Layer2Result | null;
}

/** Page outcomes for the progress display: no page text. */
export async function listPageSummaries(userId: string, versionId: string): Promise<PageSummaryRow[]> {
  const { rows } = await getPool().query<PageSummaryRow>(
    `SELECT page_no AS "pageNo", table_confidence AS "tableConfidence", layer2
       FROM pages WHERE user_id = $1 AND version_id = $2 ORDER BY page_no`,
    [userId, versionId],
  );
  return rows;
}
