import type { DetectedTable, PageLayout } from "./detect";

function escapeCell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function row(cells: string[]): string {
  return `| ${cells.map(escapeCell).join(" | ")} |`;
}

/** A GitHub-flavoured markdown table, first row as the header. */
export function tableToMarkdown(table: Pick<DetectedTable, "header" | "rows">): string {
  const width = Math.max(table.header.length, ...table.rows.map((r) => r.length));
  const pad = (cells: string[]): string[] => [...cells, ...Array<string>(width - cells.length).fill("")];
  return [row(pad(table.header)), row(Array<string>(width).fill("---")), ...table.rows.map((r) => row(pad(r)))].join(
    "\n",
  );
}

/** The page in reading order: text lines as-is, tables as markdown tables. */
export function pageToMarkdown(page: PageLayout): string {
  return page.blocks.map((b) => (b.kind === "text" ? b.text : tableToMarkdown(b.table))).join("\n\n");
}
