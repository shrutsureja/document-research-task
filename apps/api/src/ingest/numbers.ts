/**
 * The layer 2 number check (docs/table-extraction.md): a vision transcription is accepted
 * only if its numbers come from the page's text layer, and it didn't drop the numbers of
 * the tables layer 1 found. Numbers are compared after normalising format, so "1,120",
 * "1120" and "$1,120" match, but "1,210" does not.
 */
const NUMBER_RE = /\d[\d,]*(?:\.\d+)?|\.\d+/g;

/** Above this share of invented or dropped numbers, the transcription is rejected. */
export const MAX_NUMBER_MISMATCH = 0.02;

function normalise(token: string): string | undefined {
  let t = token.replace(/,/g, "");
  if (t.startsWith(".")) t = `0${t}`;
  if (t.includes(".")) t = t.replace(/0+$/, "").replace(/\.$/, "");
  t = t.replace(/^0+(?=\d)/, "");
  return t === "" ? undefined : t;
}

/** Normalised numbers in a text, in order, duplicates kept. */
export function extractNumbers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    // Strip a trailing comma that is punctuation, not a thousands separator.
    const n = normalise(m[0].replace(/,+$/, ""));
    if (n !== undefined) out.push(n);
  }
  return out;
}

export interface NumberCheck {
  ok: boolean;
  /** Numbers in the transcription. */
  total: number;
  /** Transcription numbers that aren't in the text layer. */
  invented: string[];
  /** Numbers from layer 1 tables that the transcription lost. */
  dropped: string[];
}

export function checkNumbers(input: { transcription: string; pageText: string; tableText: string }): NumberCheck {
  const found = extractNumbers(input.transcription);
  const source = new Set(extractNumbers(input.pageText));
  const inTranscription = new Set(found);
  const invented = [...new Set(found.filter((n) => !source.has(n)))];
  const tableNumbers = [...new Set(extractNumbers(input.tableText))];
  const dropped = tableNumbers.filter((n) => !inTranscription.has(n));
  const inventedShare = found.length === 0 ? 0 : found.filter((n) => !source.has(n)).length / found.length;
  const droppedShare = tableNumbers.length === 0 ? 0 : dropped.length / tableNumbers.length;
  return {
    ok: inventedShare <= MAX_NUMBER_MISMATCH && droppedShare <= MAX_NUMBER_MISMATCH,
    total: found.length,
    invented,
    dropped,
  };
}
