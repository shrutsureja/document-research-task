import type { TextItem } from "../pdf-pages";

/** Items closer than this fraction of the font size are part of the same cell (word gaps). */
const SEGMENT_GAP_EM = 0.5;
/** Items whose baselines differ by less than this fraction of the font size share a line. */
const LINE_Y_TOLERANCE_EM = 0.4;

/** A horizontal run of text on one line: one cell candidate. */
export interface Segment {
  text: string;
  x0: number;
  x1: number;
  fontSize: number;
}

export interface Line {
  /** Baseline, from the top of the page. */
  y: number;
  segments: Segment[];
  fontSize: number;
}

/**
 * Groups items into lines by baseline, then splits each line into segments wherever the
 * horizontal gap is wider than a word gap.
 */
export function groupLines(items: TextItem[]): Line[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: TextItem[][] = [];
  for (const item of sorted) {
    const current = rows.at(-1);
    const ref = current?.[0];
    if (current && ref && Math.abs(item.y - ref.y) <= LINE_Y_TOLERANCE_EM * Math.max(ref.fontSize, item.fontSize)) {
      current.push(item);
    } else {
      rows.push([item]);
    }
  }
  return rows.map((row) => {
    const byX = [...row].sort((a, b) => a.x - b.x);
    const segments: Segment[] = [];
    for (const item of byX) {
      const prev = segments.at(-1);
      const gap = prev ? item.x - prev.x1 : Infinity;
      if (prev && gap < SEGMENT_GAP_EM * Math.max(prev.fontSize, item.fontSize)) {
        const needsSpace = gap > 0.15 * item.fontSize && !prev.text.endsWith(" ") && !item.str.startsWith(" ");
        prev.text += (needsSpace ? " " : "") + item.str;
        prev.x1 = Math.max(prev.x1, item.x + item.width);
      } else {
        segments.push({ text: item.str, x0: item.x, x1: item.x + item.width, fontSize: item.fontSize });
      }
    }
    for (const s of segments) s.text = s.text.replace(/\s+/g, " ").trim();
    const y = row.reduce((sum, i) => sum + i.y, 0) / row.length;
    const fontSize = Math.max(...row.map((i) => i.fontSize));
    return { y, segments: segments.filter((s) => s.text !== ""), fontSize };
  });
}

export function lineText(line: Line): string {
  return line.segments.map((s) => s.text).join(" ");
}
