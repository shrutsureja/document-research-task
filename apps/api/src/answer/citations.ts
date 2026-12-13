import type { Segment } from "@app/shared";
import { extractNumbers } from "../ingest/numbers";

/**
 * The citation check (docs/answers-and-citations.md, step 5). The answer is split into
 * units: sentences of paragraphs, list items and table rows. A unit is supported only if:
 * - it cites at least one source label, and every label is a source sent for this turn
 * - every number in it appears in one of the sources it cites
 * - enough of its content words appear in those sources
 * Headings, table header rows, short titles ("**Technical skills**") and short lead-in
 * lines ("Costs by volume:") are structure, not claims, and aren't checked. A sentence without its own label is checked against the
 * labels of the nearest labelled sentence in the same paragraph (or, before a table, the
 * paragraph above it): the numbers and wording must still be in those sources.
 */
export const MIN_WORD_OVERLAP = 0.5;
/** Units with fewer content words than this skip the overlap check (labels and numbers still apply). */
const MIN_WORDS_FOR_OVERLAP = 3;
/** A lead-in line: ends with a colon, no label, no number, at most this many words. */
const LEAD_IN_MAX_WORDS = 12;
/** A title line: a one-line paragraph, no label, no number, no full stop, at most this many words. */
const TITLE_MAX_WORDS = 8;

const LABEL_RE = /\[(S\d+)\]/g;
const LIST_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
const STOPWORDS = new Set(
  (
    "the and for are was were with that this from have has had not but its it's into than then them they their there these those " +
    "what which who whom when where why how all any each both few more most other some such only own same very can will just " +
    "also about above after again against below between during before under over out off per our ours you your yours his her " +
    "hers him she he its was been being did does doing would should could may might must shall one two three source sources " +
    "document documents according reported report shows show listed list total value values"
  ).split(" "),
);

function stem(word: string): string {
  return word.replace(/(ings|ing|edly|ed|es|s|ly)$/, "");
}

function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z-]*[a-z]/g) ?? []).filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

export function labelsIn(text: string): string[] {
  return [...new Set([...text.matchAll(LABEL_RE)].map((m) => m[1] ?? ""))].filter((l) => l !== "");
}

/** Splits a paragraph into sentences, keeping labels that follow the full stop with their sentence. */
export function splitSentences(paragraph: string): string[] {
  const out: string[] = [];
  const re = /[.!?]["”')\]]*((?:\s*\[S\d+\])*)\s+(?=["“(]?[A-Z0-9])/g;
  let start = 0;
  for (const m of paragraph.matchAll(re)) {
    const end = (m.index ?? 0) + m[0].length;
    out.push(paragraph.slice(start, end).trim());
    start = end;
  }
  const rest = paragraph.slice(start).trim();
  if (rest !== "") out.push(rest);
  return out;
}

interface Unit {
  text: string;
  block: Segment["block"];
  blockIndex: number;
  checked: boolean;
  /** For paragraph units: how many source lines the paragraph had. */
  paragraphLines?: number;
}

function parseUnits(answer: string): Unit[] {
  const lines = answer.replace(/\r\n?/g, "\n").split("\n");
  const units: Unit[] = [];
  let blockIndex = -1;
  let para: string[] = [];
  let inList = false;
  const flushPara = (): void => {
    if (para.length === 0) return;
    blockIndex++;
    for (const s of splitSentences(para.join(" ")))
      units.push({ text: s, block: "paragraph", blockIndex, checked: true, paragraphLines: para.length });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed === "") {
      flushPara();
      inList = false;
      i++;
      continue;
    }
    if (/^#{1,6}\s/.test(trimmed)) {
      flushPara();
      inList = false;
      blockIndex++;
      units.push({ text: trimmed, block: "heading", blockIndex, checked: false });
      i++;
      continue;
    }
    if (trimmed.startsWith("|")) {
      flushPara();
      inList = false;
      blockIndex++;
      let row = 0;
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        const r = (lines[i] ?? "").trim();
        const separator = /^\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*\|?$/.test(r);
        if (!separator) units.push({ text: r, block: "table", blockIndex, checked: row > 0 });
        row++;
        i++;
      }
      continue;
    }
    if (LIST_RE.test(line)) {
      flushPara();
      if (!inList) blockIndex++;
      inList = true;
      units.push({ text: trimmed, block: "list", blockIndex, checked: true });
      i++;
      continue;
    }
    if (inList) {
      // A continuation line of the previous list item.
      const last = units.at(-1);
      if (last) last.text += ` ${trimmed}`;
      i++;
      continue;
    }
    para.push(trimmed);
    i++;
  }
  flushPara();
  // A short title on its own line, followed by more of the answer, is structure. It is
  // shown as a heading.
  for (const [k, u] of units.entries()) {
    const prev = units[k - 1];
    const next = units[k + 1];
    const alone = prev?.blockIndex !== u.blockIndex && next?.blockIndex !== u.blockIndex;
    if (u.block === "paragraph" && alone && u.paragraphLines === 1 && next !== undefined && isTitle(u.text)) {
      u.block = "heading";
      u.checked = false;
    }
  }
  // A short unlabelled line ending in ":" that introduces a list or table is structure.
  for (const [k, u] of units.entries()) {
    const next = units[k + 1];
    const last = next === undefined || next.blockIndex !== u.blockIndex;
    if (
      u.block === "paragraph" &&
      last &&
      next !== undefined &&
      (next.block === "list" || next.block === "table") &&
      isLeadIn(u.text)
    ) {
      u.checked = false;
    }
  }
  return units;
}

function isTitle(text: string): boolean {
  const t = text.trim();
  const plain = t.replace(/^\*\*(.+)\*\*:?$/, "$1").replace(/:$/, "").trim();
  return (
    plain !== "" &&
    !/[.!?]$/.test(plain) &&
    !plain.includes("**") &&
    labelsIn(plain).length === 0 &&
    extractNumbers(plain).length === 0 &&
    plain.split(/\s+/).length <= TITLE_MAX_WORDS
  );
}

function isLeadIn(text: string): boolean {
  const t = text.replace(/\*\*/g, "").trim();
  return (
    t.endsWith(":") &&
    labelsIn(t).length === 0 &&
    extractNumbers(t).length === 0 &&
    t.split(/\s+/).length <= LEAD_IN_MAX_WORDS
  );
}

/** Labels of the nearest labelled sentence in the same paragraph: the next one first, then the previous. */
function paragraphLabels(units: Unit[], k: number): string[] {
  const block = units[k]?.blockIndex;
  for (const step of [1, -1]) {
    for (let j = k + step; j >= 0 && j < units.length && units[j]?.blockIndex === block; j += step) {
      const labels = labelsIn(units[j]?.text ?? "");
      if (labels.length > 0) return labels;
    }
  }
  return [];
}

/**
 * For an unlabelled list item: the labels of the paragraph line just before its list (the
 * lead-in), from that line or, failing that, its own paragraph. Nothing is carried from an
 * earlier list or from another item of the same list.
 */
function leadInLabels(units: Unit[], k: number): string[] {
  const block = units[k]?.blockIndex;
  let first = k;
  while (first > 0 && units[first - 1]?.block === "list" && units[first - 1]?.blockIndex === block) first--;
  const lead = units[first - 1];
  if (lead === undefined || lead.block !== "paragraph" || block === undefined || lead.blockIndex !== block - 1) return [];
  const own = labelsIn(lead.text);
  return own.length > 0 ? own : paragraphLabels(units, first - 1);
}

export interface CheckResult {
  segments: Segment[];
  supportedCount: number;
  /** Labels cited by supported units. */
  citedLabels: Set<string>;
}

/** Checks an answer against this turn's sources (label -> chunk text). */
export function checkAnswer(answer: string, sources: Map<string, string>): CheckResult {
  const units = parseUnits(answer);
  // Table rows rarely carry their own labels: they take the labels of the sentence just before the table.
  // Unlabelled list items take the labels of their lead-in line (leadInLabels).
  let lastLabels: string[] = [];
  const segments: Segment[] = units.map((u, k) => {
    let labels = labelsIn(u.text);
    if (u.block === "table" && labels.length === 0) labels = lastLabels;
    if (u.block === "paragraph" && labels.length === 0 && u.checked) labels = paragraphLabels(units, k);
    if (u.block === "list" && labels.length === 0) labels = leadInLabels(units, k);
    if (u.block === "paragraph" || u.block === "list") lastLabels = labels.length > 0 ? labels : lastLabels;
    if (!u.checked) return { text: u.text, block: u.block, blockIndex: u.blockIndex, supported: null, labels, reasons: [] };

    const reasons: string[] = [];
    const known = labels.filter((l) => sources.has(l));
    if (labels.length === 0) reasons.push("cites no source");
    else if (known.length < labels.length) reasons.push("cites a source that wasn't provided");
    const cited = known.map((l) => sources.get(l) ?? "").join("\n");

    const claim = u.text.replace(LABEL_RE, " ").replace(LIST_RE, "");
    const sourceNumbers = new Set(extractNumbers(cited));
    const missing = [...new Set(extractNumbers(claim))].filter((n) => !sourceNumbers.has(n));
    if (known.length > 0 && missing.length > 0) reasons.push(`numbers not in the cited source: ${missing.join(", ")}`);

    const words = contentWords(claim);
    if (known.length > 0 && words.length >= MIN_WORDS_FOR_OVERLAP) {
      const sourceStems = new Set(contentWords(cited).map(stem));
      const found = words.filter((w) => sourceStems.has(stem(w))).length;
      if (found / words.length < MIN_WORD_OVERLAP) reasons.push("wording doesn't match the cited source");
    }
    return { text: u.text, block: u.block, blockIndex: u.blockIndex, supported: reasons.length === 0, labels: known, reasons };
  });
  const supported = segments.filter((s) => s.supported === true);
  return {
    segments,
    supportedCount: supported.length,
    citedLabels: new Set(supported.flatMap((s) => s.labels)),
  };
}
