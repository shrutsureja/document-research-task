import type { PageText } from "../pdf-pages";
import { groupLines, lineText, type Line, type Segment } from "./layout";

/**
 * Layer 1 table detection: layout only, no AI. See docs/table-extraction.md.
 *
 * 1. Lines are grouped by baseline and split into segments at gaps wider than a word gap.
 * 2. A region starts at a line with 2+ segments. Each following line joins it if every one
 *    of its segments falls inside exactly one column of the region (or in a gap between
 *    columns, which opens a new column), and no two segments share a column.
 * 3. A region with 3+ lines and 2+ columns is a table. Lines much closer together than the
 *    usual row pitch are wrapped continuations of the row above.
 * 4. Confidence comes from column alignment, filled cells and numeric alignment, with
 *    penalties for the cases layer 1 is known to get wrong.
 */

/** Below this, the page goes to layer 2 (vision). */
export const LOW_CONFIDENCE = 0.8;

const MIN_TABLE_LINES = 3;
const MIN_COLUMNS = 2;
/** A line further below the previous one than this multiple of the region's line pitch ends the region. */
const MAX_GAP_FACTOR = 2;
/** A line closer than this fraction of the usual row pitch is a wrapped continuation. */
const CONTINUATION_GAP_FACTOR = 0.7;

export interface ConfidenceParts {
  alignment: number;
  filled: number;
  numeric: number;
  /** Multiplier from known-weak patterns, 1 when none apply. */
  penalty: number;
  reasons: string[];
}

export interface DetectedTable {
  pageNo: number;
  header: string[];
  rows: string[][];
  confidence: number;
  parts: ConfidenceParts;
  /** Left and right x of each column. */
  columns: Array<[number, number]>;
  /** True when this table continues one that ended the previous page. */
  continued: boolean;
}

export type Block = { kind: "text"; text: string } | { kind: "table"; table: DetectedTable };

export interface PageLayout {
  pageNo: number;
  blocks: Block[];
}

interface Region {
  lines: Line[];
  columns: Array<[number, number]>;
  /** Number of columns the first line defined. */
  initialColumns: number;
}

const NUMERIC_RE =
  /^[(\-−+]?[$€£¥]?\s?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?\s?%?\)?$|^\d{4}-\d{2}-\d{2}$|^[(\-−+]?[$€£¥]?\.\d+%?\)?$/;

export function isNumeric(text: string): boolean {
  return NUMERIC_RE.test(text.trim());
}

function overlaps(seg: Segment, col: [number, number], tol = 1): boolean {
  return seg.x0 < col[1] + tol && seg.x1 > col[0] - tol;
}

/**
 * Maps each segment of the line to a column index, adding columns for segments that fall in
 * gaps. Returns null when the line doesn't fit (a segment spans two columns, or two segments
 * share one).
 */
function fitLine(columns: Array<[number, number]>, line: Line): { columns: Array<[number, number]>; map: number[] } | null {
  const next = columns.map((c): [number, number] => [c[0], c[1]]);
  const placed: Segment[] = [];
  for (const seg of line.segments) {
    const hits = next.map((c, i) => (overlaps(seg, c) ? i : -1)).filter((i) => i >= 0);
    if (hits.length > 1) return null;
    const hit = hits[0];
    if (hit === undefined) {
      next.push([seg.x0, seg.x1]);
    } else {
      const col = next[hit];
      if (!col) return null;
      col[0] = Math.min(col[0], seg.x0);
      col[1] = Math.max(col[1], seg.x1);
    }
    placed.push(seg);
  }
  // Widening columns can make two of them touch; that means the line merged them.
  const order = next.map((c, i) => ({ c, i })).sort((a, b) => a.c[0] - b.c[0]);
  for (let k = 1; k < order.length; k++) {
    const prev = order[k - 1];
    const cur = order[k];
    if (prev && cur && cur.c[0] < prev.c[1]) return null;
  }
  const sorted = order.map((o) => o.c);
  const map = placed.map((seg) => sorted.findIndex((c) => overlaps(seg, c, 0)));
  if (new Set(map).size !== map.length || map.includes(-1)) return null;
  return { columns: sorted, map };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
}

function findRegions(lines: Line[]): Array<{ start: number; end: number; region: Region }> {
  const found: Array<{ start: number; end: number; region: Region }> = [];
  let i = 0;
  while (i < lines.length) {
    const first = lines[i];
    if (!first || first.segments.length < MIN_COLUMNS) {
      i++;
      continue;
    }
    const firstFit = fitLine([], first);
    if (!firstFit) {
      i++;
      continue;
    }
    const region: Region = { lines: [first], columns: firstFit.columns, initialColumns: firstFit.columns.length };
    let j = i + 1;
    while (j < lines.length) {
      const line = lines[j];
      const prev = lines[j - 1];
      if (!line || !prev) break;
      const gaps = region.lines.slice(1).map((l, k) => l.y - (region.lines[k]?.y ?? l.y));
      const pitch = gaps.length > 0 ? median(gaps) : 2.5 * prev.fontSize;
      if (line.y - prev.y > MAX_GAP_FACTOR * pitch) break;
      const fit = fitLine(region.columns, line);
      if (!fit) break;
      // A single-segment line only joins once the region already looks like a table.
      if (line.segments.length < MIN_COLUMNS && region.lines.length < 2) break;
      region.columns = fit.columns;
      region.lines.push(line);
      j++;
    }
    // Trailing single-segment lines are more likely text after the table than rows, unless
    // they sit as close as a wrapped continuation line does.
    const rowPitch = percentile(
      region.lines.slice(1).map((l, k) => l.y - (region.lines[k]?.y ?? l.y)),
      0.75,
    );
    while (region.lines.length > 1) {
      const last = region.lines.at(-1);
      const before = region.lines.at(-2);
      if (!last || !before || last.segments.length >= MIN_COLUMNS) break;
      if (last.y - before.y < CONTINUATION_GAP_FACTOR * rowPitch) break;
      region.lines.pop();
      j--;
    }
    const multi = region.lines.filter((l) => l.segments.length >= MIN_COLUMNS).length;
    if (region.lines.length >= MIN_TABLE_LINES && region.columns.length >= MIN_COLUMNS && multi >= MIN_TABLE_LINES - 1) {
      found.push({ start: i, end: j, region });
      i = j;
    } else {
      i++;
    }
  }
  return found;
}

interface BuiltRows {
  cells: Segment[][][];
  continuations: number;
}

/** Assigns each line's segments to columns, folding wrapped continuation lines into the row above. */
function buildRows(region: Region): BuiltRows {
  const gaps = region.lines.slice(1).map((l, k) => l.y - (region.lines[k]?.y ?? l.y));
  const rowPitch = percentile(gaps, 0.75);
  const cells: Segment[][][] = [];
  let continuations = 0;
  region.lines.forEach((line, idx) => {
    const fit = fitLine(region.columns, line);
    const map = fit?.map ?? [];
    const gap = idx > 0 ? line.y - (region.lines[idx - 1]?.y ?? line.y) : Infinity;
    const prevRow = cells.at(-1);
    const fillsFirst = map.includes(0);
    const isContinuation =
      prevRow !== undefined &&
      map.length < region.columns.length &&
      (gap < CONTINUATION_GAP_FACTOR * rowPitch || (!fillsFirst && (prevRow[0]?.length ?? 0) > 0 && gap <= rowPitch));
    if (isContinuation && prevRow) {
      map.forEach((col, k) => {
        const seg = line.segments[k];
        if (seg) prevRow[col]?.push(seg);
      });
      continuations++;
      return;
    }
    const row: Segment[][] = region.columns.map(() => []);
    map.forEach((col, k) => {
      const seg = line.segments[k];
      if (seg) row[col]?.push(seg);
    });
    cells.push(row);
  });
  return { cells, continuations };
}

function cellText(segs: Segment[]): string {
  return segs.map((s) => s.text).join(" ").trim();
}

function scoreTable(cells: Segment[][][], region: Region, continuations: number): ConfidenceParts {
  const body = cells.slice(1);
  const ncols = region.columns.length;
  const fontSize = median(region.lines.map((l) => l.fontSize)) || 10;
  const reasons: string[] = [];

  // Alignment: per column, the tightest of left / right / centre edge spread.
  const colScores: number[] = [];
  let numericCols = 0;
  let numericAligned = 0;
  for (let c = 0; c < ncols; c++) {
    const spans = body
      .map((row) => row[c] ?? [])
      .filter((segs) => segs.length > 0)
      .map((segs): [number, number] => [Math.min(...segs.map((s) => s.x0)), Math.max(...segs.map((s) => s.x1))]);
    if (spans.length < 2) continue;
    const spread = (vals: number[]): number => Math.max(...vals) - Math.min(...vals);
    const left = spread(spans.map((s) => s[0]));
    const right = spread(spans.map((s) => s[1]));
    const centre = spread(spans.map((s) => (s[0] + s[1]) / 2));
    const best = Math.min(left, right, centre);
    colScores.push(Math.max(0, Math.min(1, 1 - (best - 1) / fontSize)));

    const texts = body.map((row) => cellText(row[c] ?? [])).filter((t) => t !== "");
    if (texts.length > 0 && texts.filter(isNumeric).length / texts.length >= 0.6) {
      numericCols++;
      if (right <= 2) numericAligned++;
    }
  }
  const alignment = colScores.length > 0 ? colScores.reduce((a, b) => a + b, 0) / colScores.length : 0;

  const total = body.length * ncols;
  const empty = body.reduce((n, row) => n + row.filter((segs) => segs.length === 0).length, 0);
  const filled = total > 0 ? 1 - empty / total : 0;

  const numeric = numericCols > 0 ? 0.5 + 0.5 * (numericAligned / numericCols) : 0.7;
  if (numericCols === 0) reasons.push("no numeric columns");

  let penalty = 1;
  if (continuations > 0) {
    penalty *= 0.75;
    reasons.push("wrapped cells");
  }
  const header = cells[0] ?? [];
  if (region.columns.length > region.initialColumns || header.some((segs) => segs.length === 0)) {
    penalty *= 0.7;
    reasons.push("header row doesn't cover every column");
  }
  if (body.length < 3) {
    penalty *= 0.9;
    reasons.push("fewer than 3 body rows");
  }
  const avgWords =
    body.flat().filter((s) => s.length > 0).reduce((n, segs) => n + cellText(segs).split(" ").length, 0) /
    Math.max(1, body.flat().filter((s) => s.length > 0).length);
  if (avgWords > 5) {
    penalty *= 0.7;
    reasons.push("cells read like prose");
  }
  return { alignment, filled, numeric, penalty, reasons };
}

function combine(parts: ConfidenceParts): number {
  const base = 0.4 * parts.alignment + 0.3 * parts.filled + 0.3 * parts.numeric;
  return Math.round(base * parts.penalty * 100) / 100;
}

/** Detects tables on one page and returns the page as ordered text and table blocks. */
export function detectPage(page: PageText): PageLayout {
  const lines = groupLines(page.items).filter((l) => l.segments.length > 0);
  const regions = findRegions(lines);
  const blocks: Block[] = [];
  let textBuf: string[] = [];
  const flush = (): void => {
    if (textBuf.length > 0) blocks.push({ kind: "text", text: textBuf.join("\n") });
    textBuf = [];
  };
  let cursor = 0;
  for (const { start, end, region } of regions) {
    for (let k = cursor; k < start; k++) {
      const l = lines[k];
      if (l) textBuf.push(lineText(l));
    }
    flush();
    const { cells, continuations } = buildRows(region);
    const parts = scoreTable(cells, region, continuations);
    const asText = cells.map((row) => row.map(cellText));
    blocks.push({
      kind: "table",
      table: {
        pageNo: page.pageNo,
        header: asText[0] ?? [],
        rows: asText.slice(1),
        confidence: combine(parts),
        parts,
        columns: region.columns,
        continued: false,
      },
    });
    cursor = end;
  }
  for (let k = cursor; k < lines.length; k++) {
    const l = lines[k];
    if (l) textBuf.push(lineText(l));
  }
  flush();
  return { pageNo: page.pageNo, blocks };
}

function sameColumns(a: Array<[number, number]>, b: Array<[number, number]>): boolean {
  if (a.length !== b.length) return false;
  return a.every((col, i) => {
    const other = b[i];
    return other !== undefined && col[0] < other[1] && other[0] < col[1];
  });
}

/**
 * Links tables split across pages: when a page ends with a table and the next page starts
 * with one that has the same columns, the second is a continuation. It takes the first
 * table's header; its own first row becomes data, unless it repeats the header.
 */
export function linkContinuations(pages: PageLayout[]): PageLayout[] {
  for (let p = 1; p < pages.length; p++) {
    const prevLast = pages[p - 1]?.blocks.at(-1);
    const curFirst = pages[p]?.blocks[0];
    if (prevLast?.kind !== "table" || curFirst?.kind !== "table") continue;
    const a = prevLast.table;
    const b = curFirst.table;
    if (!sameColumns(a.columns, b.columns)) continue;
    const repeatsHeader = b.header.every((h, i) => h === a.header[i]);
    b.rows = repeatsHeader ? b.rows : [b.header, ...b.rows];
    b.header = [...a.header];
    b.continued = true;
  }
  return pages;
}

export function detectDocument(pages: PageText[]): PageLayout[] {
  return linkContinuations(pages.map(detectPage));
}
