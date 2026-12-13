import type { Logger } from "../logger";
import { ProviderError, type ChatProvider } from "../providers/types";
import type { Layer2Result } from "../data/versions";
import type { PageText } from "./pdf-pages";
import { parseMarkdownBlocks, type ContentBlock } from "./markdown-blocks";
import { checkNumbers } from "./numbers";
import { LOW_CONFIDENCE, type PageLayout } from "./tables/detect";
import { groupLines, lineText } from "./tables/layout";
import { tableToMarkdown } from "./tables/markdown";

/**
 * Layer 2 (docs/table-extraction.md): the vision model, only for scans and pages where
 * layer 1 found a low-confidence table. Its output is accepted only if it passes the
 * number check against the text layer; otherwise layer 1 stays and the page is flagged.
 */

/** A page with less text than this is treated as a scan. */
export const SCAN_MIN_CHARS = 20;

export type RenderPage = (pdfBytes: Uint8Array, pageNo: number) => Promise<Buffer>;

export interface PageResult {
  blocks: ContentBlock[];
  layer1Markdown: string;
  transcription: string | null;
  tableConfidence: number | null;
  layer2: Layer2Result | null;
  detail: Record<string, unknown> | null;
}

/** The page's text layer in reading order, one line per text line. */
export function pageTextLayer(page: PageText): string {
  return groupLines(page.items)
    .map(lineText)
    .filter((l) => l.trim() !== "")
    .join("\n");
}

function layer1Blocks(layout: PageLayout): ContentBlock[] {
  return layout.blocks.map((b) =>
    b.kind === "text"
      ? { kind: "text", text: b.text }
      : { kind: "table", header: b.table.header, rows: b.table.rows, continued: b.table.continued },
  );
}

function layer1Markdown(layout: PageLayout): string {
  return layout.blocks.map((b) => (b.kind === "text" ? b.text : tableToMarkdown(b.table))).join("\n\n");
}

export function needsLayer2(page: PageText, layout: PageLayout): "scan" | "low_confidence" | null {
  if (pageTextLayer(page).replace(/\s+/g, "").length < SCAN_MIN_CHARS) return "scan";
  const low = layout.blocks.some((b) => b.kind === "table" && b.table.confidence < LOW_CONFIDENCE);
  return low ? "low_confidence" : null;
}

function errorCode(err: unknown): string {
  return err instanceof ProviderError ? err.code : "error";
}

/** Runs layers 1 and 2 for one PDF page and decides which output the page keeps. */
export async function processPdfPage(input: {
  pdfBytes: Uint8Array;
  page: PageText;
  layout: PageLayout;
  vision: ChatProvider;
  renderPage: RenderPage;
  log: Logger;
}): Promise<PageResult> {
  const { page, layout, vision, log } = input;
  const tables = layout.blocks.flatMap((b) => (b.kind === "table" ? [b.table] : []));
  const base: PageResult = {
    blocks: layer1Blocks(layout),
    layer1Markdown: layer1Markdown(layout),
    transcription: null,
    tableConfidence: tables.length > 0 ? Math.min(...tables.map((t) => t.confidence)) : null,
    layer2: null,
    detail: null,
  };
  const reason = needsLayer2(page, layout);
  if (reason === null) return base;

  const pageText = pageTextLayer(page);
  let transcription: string;
  try {
    if (!vision.transcribePage) throw new ProviderError("not_configured", vision.name, "The vision model can't read images.");
    const image = await input.renderPage(input.pdfBytes, page.pageNo);
    transcription = await vision.transcribePage({ image, pageText });
  } catch (err: unknown) {
    const code = errorCode(err);
    log.warn({ pageNo: page.pageNo, reason, code }, "layer 2 transcription failed");
    const message = err instanceof ProviderError ? err.message : "The page could not be transcribed.";
    return {
      ...base,
      layer2: reason === "scan" ? "unreadable" : "unavailable",
      detail: { reason, errorCode: code, message },
    };
  }

  if (reason === "scan") {
    // No text layer to check against: kept, and labelled as a transcription in the UI.
    return { ...base, blocks: parseMarkdownBlocks(transcription), transcription, layer2: "scan", detail: { reason } };
  }

  const tableText = tables.map((t) => tableToMarkdown(t)).join("\n");
  const check = checkNumbers({ transcription, pageText, tableText });
  const detail = {
    reason,
    numbers: check.total,
    invented: check.invented.slice(0, 20),
    dropped: check.dropped.slice(0, 20),
  };
  log.info(
    { pageNo: page.pageNo, numbers: check.total, invented: check.invented.length, dropped: check.dropped.length, ok: check.ok },
    "layer 2 number check",
  );
  if (!check.ok) return { ...base, transcription, layer2: "rejected", detail };
  return { ...base, blocks: parseMarkdownBlocks(transcription), transcription, layer2: "accepted", detail };
}
