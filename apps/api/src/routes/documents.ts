import { deleteDocument } from "../data/documents";
import { createHash } from "node:crypto";
import { Router, type RequestHandler } from "express";
import multer, { MulterError } from "multer";
import { z } from "zod";
import {
  uploadFileNameSchema,
  type DocumentList,
  type DocumentResponse,
  type DocumentSummary,
  type PageList,
  type PageView,
} from "@app/shared";
import { currentUser, requireUser } from "../auth/middleware";
import {
  createUploadedDocument,
  getDocumentWithStatus,
  listDocumentsWithStatus,
  listPageSummaries,
  getVersionFile,
  getVersionPage,
  claimReembed,
  type DocumentWithStatus, addVersion, VersionInProgressError } from "../data/versions";
import { HttpError, notFound } from "../http/errors";
import { renderPagePng } from "../ingest/render-page";
import { MAX_UPLOAD_BYTES, MIME_TYPES, sniffFileKind, UnsupportedFileError } from "../ingest/filetype";

/**
 * Documents: upload, list, status. Thin: validate, call data/, respond.
 * Another user's document id is a plain 404.
 */
const idParam = z.object({ id: z.uuid() });
const pageParams = z.object({
  id: z.uuid(),
  versionNo: z.coerce.number().int().min(1).max(100_000),
  pageNo: z.coerce.number().int().min(1).max(100_000),
});

function toSummary(d: DocumentWithStatus, embeddingModel: string): DocumentSummary {
  return {
    id: d.id,
    title: d.title,
    currentVersionId: d.currentVersionId,
    createdAt: d.createdAt.toISOString(),
    latest: d.latest ? { ...d.latest, createdAt: d.latest.createdAt.toISOString() } : null,
    current: d.current ? { ...d.current, createdAt: d.current.createdAt.toISOString() } : null,
    needsReembed:
      d.current !== null && d.current.embeddingModel !== null && d.current.embeddingModel !== embeddingModel,
  };
}

interface CheckedUpload {
  fileName: string;
  mimeType: string;
  bytes: Buffer;
  sha256: Buffer;
}

/** The uploaded file, with its name decoded and its type checked by content. */
function checkedUpload(file: Express.Multer.File | undefined): CheckedUpload {
  if (!file) throw new HttpError(400, "bad_upload", "Send one file in the \"file\" field.");
  // Browsers send the name as latin1 in multipart headers; decode it back to UTF-8.
  const fileName = uploadFileNameSchema.parse(Buffer.from(file.originalname, "latin1").toString("utf8"));
  try {
    const kind = sniffFileKind(file.buffer, fileName);
    return {
      fileName,
      mimeType: MIME_TYPES[kind],
      bytes: file.buffer,
      sha256: createHash("sha256").update(file.buffer).digest(),
    };
  } catch (err: unknown) {
    if (err instanceof UnsupportedFileError) throw new HttpError(415, "unsupported_file", err.message);
    throw err;
  }
}

/** multer keeps the file in memory (it is going into Postgres anyway), capped at 25 MB. */
function singleFile(): RequestHandler {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } });
  const handler = upload.single("file");
  return (req, res, next) => {
    handler(req, res, (err: unknown) => {
      if (err instanceof MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          next(new HttpError(413, "file_too_large", "Files can be at most 25 MB."));
          return;
        }
        next(new HttpError(400, "bad_upload", "Send one file in the \"file\" field."));
        return;
      }
      next(err);
    });
  };
}

function titleFrom(fileName: string): string {
  const base = fileName.replace(/\.[a-z0-9]+$/i, "").trim();
  return base === "" ? fileName : base;
}

export interface DocumentsDeps {
  /** Called after an upload is queued, so the ingestion worker starts at once. */
  onUploaded: () => void;
  /** The configured embedding model, to tell which documents need re-embedding. */
  embeddingModel: string;
  /** Re-embeds a claimed version in the background. */
  startReembed: (userId: string, versionId: string) => void;
}

export function documentsRouter(deps: DocumentsDeps): Router {
  const onUploaded = deps.onUploaded;
  const router = Router();
  router.use(requireUser);

  router.get("/", async (_req, res) => {
    const user = currentUser(res);
    const body: DocumentList = { documents: (await listDocumentsWithStatus(user.id)).map((d) => toSummary(d, deps.embeddingModel)) };
    res.json(body);
  });

  router.post("/", singleFile(), async (req, res) => {
    const user = currentUser(res);
    const upload = checkedUpload(req.file);
    const { documentId } = await createUploadedDocument(user.id, { ...upload, title: titleFrom(upload.fileName) });
    onUploaded();
    const doc = await getDocumentWithStatus(user.id, documentId);
    if (!doc) throw new Error("uploaded document not found");
    const body: DocumentResponse = { document: toSummary(doc, deps.embeddingModel) };
    res.status(201).json(body);
  });

  router.get("/:id", async (req, res) => {
    const user = currentUser(res);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw notFound();
    const doc = await getDocumentWithStatus(user.id, parsed.data.id);
    if (!doc) throw notFound();
    const body: DocumentResponse = { document: toSummary(doc, deps.embeddingModel) };
    res.json(body);
  });

  /** Page outcomes of the newest version (the one processing, or the current one). */
  router.get("/:id/pages", async (req, res) => {
    const user = currentUser(res);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw notFound();
    const doc = await getDocumentWithStatus(user.id, parsed.data.id);
    if (!doc) throw notFound();
    const versionId = doc.latest?.id ?? null;
    const pages = versionId ? await listPageSummaries(user.id, versionId) : [];
    const body: PageList = { versionId, pages };
    res.json(body);
  });

  /** One page of a ready version, for the page viewer. */
  router.get("/:id/versions/:versionNo/pages/:pageNo", async (req, res) => {
    const user = currentUser(res);
    const parsed = pageParams.safeParse(req.params);
    if (!parsed.success) throw notFound();
    const page = await getVersionPage(user.id, parsed.data.id, parsed.data.versionNo, parsed.data.pageNo);
    if (!page) throw notFound();
    const hasImage = page.mimeType === "application/pdf";
    const body: PageView = {
      documentId: page.documentId,
      documentTitle: page.documentTitle,
      versionNo: page.versionNo,
      current: page.current,
      pageNo: parsed.data.pageNo,
      pageCount: page.pageCount,
      hasImage,
      text: hasImage ? null : page.pageText,
    };
    res.set("Cache-Control", "private, no-store").json(body);
  });

  /**
   * The page rendered to PNG from the stored PDF, on request. A version's bytes never
   * change, so the browser may keep it briefly; it's private to this user.
   */
  router.get("/:id/versions/:versionNo/pages/:pageNo/image", async (req, res) => {
    const user = currentUser(res);
    const parsed = pageParams.safeParse(req.params);
    if (!parsed.success) throw notFound();
    const page = await getVersionPage(user.id, parsed.data.id, parsed.data.versionNo, parsed.data.pageNo);
    if (!page || page.mimeType !== "application/pdf") throw notFound();
    const file = await getVersionFile(user.id, page.versionId);
    if (!file) throw notFound();
    const png = await renderPagePng(file.bytes, parsed.data.pageNo);
    res.set("Cache-Control", "private, max-age=300").type("image/png").send(png);
  });

  /**
   * Uploads a new version. The current version stays searchable until this one is ready;
   * then the worker swaps them in one transaction (docs/data-lifecycle.md).
   */
  router.post("/:id/versions", singleFile(), async (req, res) => {
    const user = currentUser(res);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw notFound();
    // Ownership first, so another user's id is a 404 whatever the file is.
    if (!(await getDocumentWithStatus(user.id, parsed.data.id))) throw notFound();
    const upload = checkedUpload(req.file);
    try {
      if (!(await addVersion(user.id, parsed.data.id, upload))) throw notFound();
    } catch (err: unknown) {
      if (err instanceof VersionInProgressError) throw new HttpError(409, "version_in_progress", err.message);
      throw err;
    }
    onUploaded();
    const doc = await getDocumentWithStatus(user.id, parsed.data.id);
    if (!doc) throw notFound();
    const body: DocumentResponse = { document: toSummary(doc, deps.embeddingModel) };
    res.status(201).json(body);
  });

  /**
   * Re-embeds the current version with the configured embedding model, from its stored
   * chunks, in the background. 202, or 409 when it's already on that model or running.
   */
  router.post("/:id/reembed", async (req, res) => {
    const user = currentUser(res);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw notFound();
    const doc = await getDocumentWithStatus(user.id, parsed.data.id);
    if (!doc) throw notFound();
    const versionId = await claimReembed(user.id, doc.id, deps.embeddingModel);
    if (!versionId) {
      throw new HttpError(409, "nothing_to_reembed", "This document is already searchable with the current model, or is being re-processed.");
    }
    // Read before starting, so the response shows the job as running even if it finishes fast.
    const updated = await getDocumentWithStatus(user.id, doc.id);
    deps.startReembed(user.id, versionId);
    if (!updated) throw notFound();
    const body: DocumentResponse = { document: toSummary(updated, deps.embeddingModel) };
    res.status(202).json(body);
  });

  /** Deletes the document and everything derived from it (docs/data-lifecycle.md). */
  router.delete("/:id", async (req, res) => {
    const user = currentUser(res);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw notFound();
    if (!(await deleteDocument(user.id, parsed.data.id))) throw notFound();
    res.status(204).end();
  });

  return router;
}
