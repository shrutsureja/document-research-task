import { tableToMarkdown } from "./tables/markdown";
import type { ContentBlock } from "./markdown-blocks";

/**
 * Chunking (docs/table-extraction.md, step 4).
 * - Text is split on line and paragraph boundaries to about TEXT_TARGET characters. Text
 *   chunks never cross a page, so every citation points at one page.
 * - A table is never split mid-row. A large table is split into row groups, and every
 *   group repeats the caption and the header row.
 */
export const TEXT_TARGET = 1200;
export const TABLE_TARGET = 1500;
/** A caption is the short line right before a table (its title or heading). */
const MAX_CAPTION = 200;

export interface PageBlocks {
  pageNo: number;
  blocks: ContentBlock[];
}

export interface ChunkDraft {
  pageNo: number;
  kind: "text" | "table";
  content: string;
}

function splitLongLine(line: string, target: number): string[] {
  if (line.length <= target) return [line];
  const sentences = line.match(/[^.!?]+[.!?]+[\])"'”’]*\s*|[^.!?]+$/g) ?? [line];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur !== "" && cur.length + s.length > target) {
      out.push(cur.trim());
      cur = "";
    }
    // A single sentence longer than the target is cut at the target.
    let rest = s;
    while (rest.length > target) {
      out.push(rest.slice(0, target).trim());
      rest = rest.slice(target);
    }
    cur += rest;
  }
  if (cur.trim() !== "") out.push(cur.trim());
  return out;
}

export function chunkText(text: string, target = TEXT_TARGET): string[] {
  const units = text
    .split("\n")
    .map((l) => l.trimEnd())
    .flatMap((l) => splitLongLine(l, target));
  const chunks: string[] = [];
  let cur: string[] = [];
  let size = 0;
  const flush = (): void => {
    const joined = cur.join("\n").trim();
    if (joined !== "") chunks.push(joined);
    cur = [];
    size = 0;
  };
  for (const unit of units) {
    // A heading starts a new chunk rather than ending the previous one.
    if (/^#{1,6}\s/.test(unit) && size > target / 3) flush();
    if (size > 0 && size + unit.length + 1 > target) flush();
    cur.push(unit);
    size += unit.length + 1;
  }
  flush();
  return chunks;
}

export function chunkTable(
  table: { header: string[]; rows: string[][] },
  caption: string | undefined,
  target = TABLE_TARGET,
): string[] {
  const prefix = caption ? `${caption}\n\n` : "";
  const render = (rows: string[][]): string => `${prefix}${tableToMarkdown({ header: table.header, rows })}`;
  if (table.rows.length === 0) return [render([])];
  const groups: string[] = [];
  let group: string[][] = [];
  for (const row of table.rows) {
    // Every group keeps at least one row, so a huge row is a chunk of its own, never split.
    if (group.length > 0 && render([...group, row]).length > target) {
      groups.push(render(group));
      group = [];
    }
    group.push(row);
  }
  if (group.length > 0) groups.push(render(group));
  return groups;
}

function captionOf(block: ContentBlock | undefined): string | undefined {
  if (block?.kind !== "text") return undefined;
  const last = block.text.trim().split("\n").at(-1)?.trim();
  if (!last || last.length > MAX_CAPTION || last.startsWith("|")) return undefined;
  return last;
}

/** Turns the document's pages into chunks, in reading order. */
export function chunkDocument(pages: PageBlocks[]): ChunkDraft[] {
  const out: ChunkDraft[] = [];
  let lastCaption: string | undefined;
  for (const page of pages) {
    page.blocks.forEach((block, i) => {
      if (block.kind === "text") {
        for (const content of chunkText(block.text)) out.push({ pageNo: page.pageNo, kind: "text", content });
        return;
      }
      // A table continued from the previous page keeps that table's caption.
      const caption = block.continued ? lastCaption : captionOf(page.blocks[i - 1]);
      const shown = block.continued && caption ? `${caption} (continued)` : caption;
      for (const content of chunkTable(block, shown)) out.push({ pageNo: page.pageNo, kind: "table", content });
      lastCaption = caption;
    });
  }
  return out;
}
