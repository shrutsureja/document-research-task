import type { PoolClient } from "pg";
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
  /** The model its chunks were embedded with; null until embedded. */
  embeddingModel: string | null;
  reembedStatus: "running" | "failed" | null;
  reembedError: string | null;
}

export interface DocumentWithStatus {
  id: string;
  title: string;
  currentVersionId: string | null;
  createdAt: Date;
  /** The newest version: the one being processed, or the current one. */
  latest: VersionStatusRow | null;
  /** The current (searched) version. */
  current: VersionStatusRow | null;
}

const VERSION_COLUMNS = `v.id, v.version_no AS "versionNo", v.status, v.stage, v.file_name AS "fileName",
  v.byte_size AS "byteSize", v.page_count AS "pageCount", v.pages_done AS "pagesDone",
  v.error_code AS "errorCode", v.error, v.created_at AS "createdAt", v.embedding_model AS "embeddingModel",
  v.reembed_status AS "reembedStatus", v.reembed_error AS "reembedError"`;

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

type VersionJson = Omit<VersionStatusRow, "createdAt"> & { createdAt: string };

function fromJson(v: unknown): VersionStatusRow | null {
  const row = v as VersionJson | null;
  return row ? { ...row, createdAt: new Date(row.createdAt) } : null;
}

/** A new version can't be added while another one is still queued or processing. */
export class VersionInProgressError extends Error {
  constructor() {
    super("A new version of this document is still being processed. Wait until it finishes, then try again.");
    this.name = "VersionInProgressError";
  }
}

/**
 * Adds a new version to a document, queued for ingestion (docs/data-lifecycle.md). The
 * current version stays current and searchable until the new one is ready. An earlier
 * failed version that never became current is removed: its error has been seen, and its
 * file bytes shouldn't linger. Returns undefined when the document isn't the user's.
 */
export async function addVersion(
  userId: string,
  documentId: string,
  upload: Omit<NewUpload, "title">,
): Promise<{ versionId: string; versionNo: number } | undefined> {
  return withTransaction(async (client) => {
    const doc = await client.query<{ current: string | null }>(
      "SELECT current_version_id AS current FROM documents WHERE user_id = $1 AND id = $2 FOR UPDATE",
      [userId, documentId],
    );
    const row = doc.rows[0];
    if (!row) return undefined;
    const busy = await client.query(
      "SELECT 1 FROM document_versions WHERE user_id = $1 AND document_id = $2 AND status IN ('queued', 'processing')",
      [userId, documentId],
    );
    if ((busy.rowCount ?? 0) > 0) throw new VersionInProgressError();
    // Numbered before the failed version is removed, so a number is never reused.
    const next = await client.query<{ n: number }>(
      "SELECT coalesce(max(version_no), 0) + 1 AS n FROM document_versions WHERE user_id = $1 AND document_id = $2",
      [userId, documentId],
    );
    await client.query(
      `DELETE FROM document_versions
        WHERE user_id = $1 AND document_id = $2 AND status = 'failed' AND id IS DISTINCT FROM $3`,
      [userId, documentId, row.current],
    );
    const ver = await client.query<{ id: string; versionNo: number }>(
      `INSERT INTO document_versions (document_id, user_id, version_no, file_name, mime_type, byte_size, sha256, file_bytes)
       VALUES ($1, $2, $8, $3, $4, $5, $6, $7)
       RETURNING id, version_no AS "versionNo"`,
      [documentId, userId, upload.fileName, upload.mimeType, upload.bytes.length, upload.sha256, upload.bytes, next.rows[0]?.n ?? 1],
    );
    const created = ver.rows[0];
    if (!created) throw new Error("insert returned no row");
    return { versionId: created.id, versionNo: created.versionNo };
  });
}

function toStatus(row: Record<string, unknown>): DocumentWithStatus {
  return {
    id: row.id as string,
    title: row.title as string,
    currentVersionId: row.currentVersionId as string | null,
    createdAt: row.createdAt as Date,
    latest: fromJson(row.latest),
    current: fromJson(row.current),
  };
}

const DOCUMENT_WITH_LATEST = `
  SELECT d.id, d.title, d.current_version_id AS "currentVersionId", d.created_at AS "createdAt",
         (SELECT row_to_json(x) FROM (SELECT ${VERSION_COLUMNS} FROM document_versions v
            WHERE v.document_id = d.id AND v.user_id = d.user_id
            ORDER BY v.version_no DESC LIMIT 1) x) AS latest,
         (SELECT row_to_json(x) FROM (SELECT ${VERSION_COLUMNS} FROM document_versions v
            WHERE v.id = d.current_version_id AND v.user_id = d.user_id) x) AS current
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

/**
 * A write that references a version deleted meanwhile (the user deleted the document
 * while it was processing) fails its foreign key: that's VersionGoneError, so the
 * pipeline stops quietly. The cascade has already removed everything else.
 */
function goneIfVersionMissing(err: unknown): never {
  if (typeof err === "object" && err !== null && "code" in err && err.code === "23503") throw new VersionGoneError();
  throw err;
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
  ).catch(goneIfVersionMissing);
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
  ).catch(goneIfVersionMissing);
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
      const gone = await client.query<{ versionNo: number }>(
        `DELETE FROM document_versions WHERE user_id = $1 AND id = $2 RETURNING version_no AS "versionNo"`,
        [userId, old],
      );
      const oldNo = gone.rows[0]?.versionNo;
      // Answers that cited the old version keep their text; their sources now say which
      // version replaced it.
      if (oldNo !== undefined) {
        await client.query(
          `UPDATE messages m
              SET citations = (
                SELECT jsonb_agg(
                         CASE WHEN e->>'documentId' = $2 AND (e->>'versionNo')::int = $3
                              THEN e || jsonb_build_object('replacedBy', $4::int)
                              ELSE e END
                         ORDER BY ord)
                  FROM jsonb_array_elements(m.citations) WITH ORDINALITY AS t(e, ord))
            WHERE m.user_id = $1
              AND m.citations @> jsonb_build_array(jsonb_build_object('documentId', $2::text, 'versionNo', $3::int))`,
          [userId, documentId, oldNo, await versionNoOf(client, userId, versionId)],
        );
      }
    }
  });
}

async function versionNoOf(client: PoolClient, userId: string, versionId: string): Promise<number> {
  const { rows } = await client.query<{ versionNo: number }>(
    `SELECT version_no AS "versionNo" FROM document_versions WHERE user_id = $1 AND id = $2`,
    [userId, versionId],
  );
  const no = rows[0]?.versionNo;
  if (no === undefined) throw new VersionGoneError();
  return no;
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

export interface VersionPage {
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNo: number;
  current: boolean;
  mimeType: string;
  pageCount: number;
  pageText: string;
}

/**
 * One page of a ready version of the user's document, found by version number. Undefined
 * when the document, version or page isn't the user's or doesn't exist (a replaced version
 * is deleted by the swap, so it isn't found either).
 */
export async function getVersionPage(
  userId: string,
  documentId: string,
  versionNo: number,
  pageNo: number,
): Promise<VersionPage | undefined> {
  const { rows } = await getPool().query<VersionPage>(
    `SELECT d.id AS "documentId", d.title AS "documentTitle", v.id AS "versionId", v.version_no AS "versionNo",
            d.current_version_id = v.id AS current, v.mime_type AS "mimeType",
            (SELECT count(*)::int FROM pages c WHERE c.user_id = $1 AND c.version_id = v.id) AS "pageCount",
            COALESCE(p.transcription, p.text) AS "pageText"
       FROM documents d
       JOIN document_versions v ON v.document_id = d.id AND v.user_id = d.user_id
       JOIN pages p ON p.version_id = v.id AND p.user_id = v.user_id
      WHERE d.user_id = $1 AND d.id = $2 AND v.version_no = $3 AND v.status = 'ready' AND p.page_no = $4`,
    [userId, documentId, versionNo, pageNo],
  );
  return rows[0];
}

/** Records the model a version's chunks were embedded with (after embedding them all). */
export async function setVersionEmbeddingModel(userId: string, versionId: string, model: string): Promise<void> {
  await getPool().query(
    "UPDATE document_versions SET embedding_model = $3, updated_at = now() WHERE user_id = $1 AND id = $2",
    [userId, versionId, model],
  );
}

/**
 * Starts re-embedding the current version of a document with `model`. Returns its version
 * id, or undefined when there is nothing to do: not the user's document, no ready current
 * version, already on `model`, or a re-embed already running.
 */
export async function claimReembed(userId: string, documentId: string, model: string): Promise<string | undefined> {
  const { rows } = await getPool().query<{ id: string }>(
    `UPDATE document_versions v
        SET reembed_status = 'running', reembed_error = NULL, updated_at = now()
       FROM documents d
      WHERE d.user_id = $1 AND d.id = $2 AND v.id = d.current_version_id AND v.user_id = d.user_id
        AND v.status = 'ready' AND v.embedding_model IS DISTINCT FROM $3
        AND v.reembed_status IS DISTINCT FROM 'running'
      RETURNING v.id`,
    [userId, documentId, model],
  );
  return rows[0]?.id;
}

/** Ends a re-embed: the version now searches with `model`. */
export async function finishReembed(userId: string, versionId: string, model: string): Promise<void> {
  await getPool().query(
    `UPDATE document_versions SET embedding_model = $3, reembed_status = NULL, reembed_error = NULL, updated_at = now()
      WHERE user_id = $1 AND id = $2 AND reembed_status = 'running'`,
    [userId, versionId, model],
  );
}

export async function failReembed(userId: string, versionId: string, message: string): Promise<void> {
  await getPool().query(
    `UPDATE document_versions SET reembed_status = 'failed', reembed_error = $3, updated_at = now()
      WHERE user_id = $1 AND id = $2 AND reembed_status = 'running'`,
    [userId, versionId, message],
  );
}
