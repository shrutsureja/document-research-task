/**
 * Splits a markdown page (a layer 2 transcription, or a .md upload) into text and table
 * blocks, so the chunker treats transcribed tables exactly like layer 1 tables.
 */
export type ContentBlock =
  | { kind: "text"; text: string }
  | { kind: "table"; header: string[]; rows: string[][]; continued: boolean };

const SEPARATOR_CELL = /^:?-{1,}:?$/;

/** Splits one markdown table row into cells, honouring \| escapes. */
export function splitRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "\\" && (body[i + 1] === "|" || body[i + 1] === "\\")) {
      cur += body[i + 1];
      i++;
    } else if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableLine(line: string): boolean {
  return line.trim().startsWith("|");
}

function isSeparator(line: string): boolean {
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((c) => SEPARATOR_CELL.test(c));
}

export function parseMarkdownBlocks(markdown: string): ContentBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ContentBlock[] = [];
  let text: string[] = [];
  const flushText = (): void => {
    const joined = text.join("\n").trim();
    if (joined !== "") blocks.push({ kind: "text", text: joined });
    text = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const next = lines[i + 1];
    if (isTableLine(line) && next !== undefined && isTableLine(next) && isSeparator(next)) {
      flushText();
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && isTableLine(lines[i] ?? "")) {
        rows.push(splitRow(lines[i] ?? ""));
        i++;
      }
      blocks.push({ kind: "table", header, rows, continued: false });
      continue;
    }
    text.push(line);
    i++;
  }
  flushText();
  return blocks;
}
