/**
 * Upload type check by content, not by extension. See .claude/rules/api.md.
 * - PDF: the bytes start with "%PDF-" (allowing a little leading junk, as readers do).
 * - Text and markdown have no magic bytes: the file must decode as UTF-8, contain no NUL
 *   bytes, and have a .txt or .md name. Binary files fail the UTF-8 or NUL check.
 */
export type FileKind = "pdf" | "text" | "markdown";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export class UnsupportedFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedFileError";
  }
}

const PDF_MAGIC = Buffer.from("%PDF-", "latin1");
/** PDF readers accept the header anywhere in the first 1024 bytes. */
const PDF_SEARCH_WINDOW = 1024;

export const MIME_TYPES: Record<FileKind, string> = {
  pdf: "application/pdf",
  text: "text/plain",
  markdown: "text/markdown",
};

export function sniffFileKind(bytes: Buffer, fileName: string): FileKind {
  if (bytes.length === 0) throw new UnsupportedFileError("The file is empty.");
  if (bytes.subarray(0, PDF_SEARCH_WINDOW).includes(PDF_MAGIC)) return "pdf";
  const ext = fileName.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext === "pdf") throw new UnsupportedFileError("This file is named .pdf but isn't a PDF.");
  if (ext !== "txt" && ext !== "md" && ext !== "markdown") {
    throw new UnsupportedFileError("Only PDF, .txt and .md files are supported.");
  }
  if (bytes.includes(0)) throw new UnsupportedFileError("The file looks binary, not text.");
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new UnsupportedFileError("Text files must be UTF-8.");
  }
  return ext === "txt" ? "text" : "markdown";
}
