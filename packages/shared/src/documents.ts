import { z } from "zod";

export const versionStatusSchema = z.enum(["queued", "processing", "ready", "failed"]);
export type VersionStatus = z.infer<typeof versionStatusSchema>;

export const versionSummarySchema = z.object({
  id: z.uuid(),
  versionNo: z.number().int(),
  status: versionStatusSchema,
  /** While processing: reading pages, then embedding chunks. */
  stage: z.enum(["reading", "embedding"]).nullable(),
  fileName: z.string(),
  byteSize: z.number().int(),
  pageCount: z.number().int().nullable(),
  pagesDone: z.number().int(),
  /** Set when status is failed, e.g. not_configured when a provider key is missing. */
  errorCode: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  /** The embedding model its chunks were made with; null until embedded. */
  embeddingModel: z.string().nullable(),
  /** A re-embed with the current model: running, or failed with reembedError. */
  reembedStatus: z.enum(["running", "failed"]).nullable(),
  reembedError: z.string().nullable(),
});
export type VersionSummary = z.infer<typeof versionSummarySchema>;

export const documentSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  /** Null until the first version is ready: only ready, current versions are searchable. */
  currentVersionId: z.uuid().nullable(),
  createdAt: z.string(),
  /** The newest version: being processed, failed, or the current one. */
  latest: versionSummarySchema.nullable(),
  /** The version being searched now (status ready), when there is one. */
  current: versionSummarySchema.nullable(),
  /**
   * True when the current version was embedded with a different model than the app uses
   * now: it isn't searched until it is re-processed.
   */
  needsReembed: z.boolean(),
});
export type DocumentSummary = z.infer<typeof documentSummarySchema>;

export const documentListSchema = z.object({ documents: z.array(documentSummarySchema) });
export type DocumentList = z.infer<typeof documentListSchema>;

export const documentResponseSchema = z.object({ document: documentSummarySchema });
export type DocumentResponse = z.infer<typeof documentResponseSchema>;

/** Uploads: 25 MB, PDF, .txt or .md, checked by content on the server. */
export const MAX_UPLOAD_MB = 25;

export const uploadFileNameSchema = z.string().trim().min(1).max(255);

/** Per-page processing detail: no page text, only what happened to the page. */
export const pageSummarySchema = z.object({
  pageNo: z.number().int(),
  /** Lowest layer 1 table confidence on the page; null when no table was found. */
  tableConfidence: z.number().nullable(),
  /** What the vision model did with the page; null when it wasn't needed. See docs/table-extraction.md. */
  layer2: z.enum(["accepted", "rejected", "unavailable", "scan", "unreadable"]).nullable(),
});
export type PageSummary = z.infer<typeof pageSummarySchema>;

export const pageListSchema = z.object({ versionId: z.uuid().nullable(), pages: z.array(pageSummarySchema) });
export type PageList = z.infer<typeof pageListSchema>;

/**
 * One page of one ready version, for the page viewer. A PDF page is shown as an image from
 * `/docs/:id/versions/:versionNo/pages/:pageNo/image`; other files have no page image, so
 * their page text comes in `text` instead.
 */
export const pageViewSchema = z.object({
  documentId: z.uuid(),
  documentTitle: z.string(),
  versionNo: z.number().int(),
  /** True when this version is the one in use. */
  current: z.boolean(),
  pageNo: z.number().int(),
  pageCount: z.number().int(),
  hasImage: z.boolean(),
  /** Page text, only when there is no image. */
  text: z.string().nullable(),
});
export type PageView = z.infer<typeof pageViewSchema>;
