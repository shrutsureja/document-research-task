import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractPages, type PageText, type TextItem } from "../pdf-pages";
import { detectDocument, detectPage, isNumeric, LOW_CONFIDENCE, type DetectedTable, type PageLayout } from "./detect";
import { pageToMarkdown, tableToMarkdown } from "./markdown";

const fixtures = join(import.meta.dirname, "..", "..", "..", "test", "fixtures", "tables");

async function load(name: string): Promise<PageLayout[]> {
  return detectDocument(await extractPages(readFileSync(join(fixtures, name))));
}

function tables(pages: PageLayout[]): DetectedTable[] {
  return pages.flatMap((p) => p.blocks.flatMap((b) => (b.kind === "table" ? [b.table] : [])));
}

describe("layer 1 table detection on fixture PDFs", () => {
  it("bordered numeric table: exact markdown, high confidence", async () => {
    const pages = await load("bordered-numeric.pdf");
    const [t, ...rest] = tables(pages);
    expect(rest).toHaveLength(0);
    expect(t).toBeDefined();
    if (!t) return;
    expect(tableToMarkdown(t)).toBe(
      [
        "| Region | Q1 | Q2 | Q3 | Q4 |",
        "| --- | --- | --- | --- | --- |",
        "| North America | 1,204.5 | 1,310.0 | 1,288.2 | 1,402.9 |",
        "| Europe | 987.1 | 1,002.4 | 1,015.0 | 1,120.6 |",
        "| Asia Pacific | 645.3 | 702.8 | 731.9 | 790.4 |",
        "| Latin America | 212.0 | 198.6 | 230.1 | 244.7 |",
        "| Total | 3,048.9 | 3,213.8 | 3,265.2 | 3,558.6 |",
      ].join("\n"),
    );
    expect(t.confidence).toBeGreaterThanOrEqual(0.95);
  });

  it("keeps the text around the table, in reading order", async () => {
    const [page] = await load("bordered-numeric.pdf");
    if (!page) throw new Error("no page");
    expect(page.blocks.map((b) => b.kind)).toEqual(["text", "table", "text"]);
    const md = pageToMarkdown(page);
    expect(md.startsWith("Quarterly revenue by region\n")).toBe(true);
    expect(md.endsWith("Revenue is shown in USD thousands. Q4 includes the December promotion.")).toBe(true);
  });

  it("borderless aligned table, including an empty cell", async () => {
    const [t] = tables(await load("borderless-aligned.pdf"));
    if (!t) throw new Error("no table");
    expect(t.header).toEqual(["Part no.", "Description", "Unit", "Qty", "Unit price"]);
    expect(t.rows).toHaveLength(6);
    expect(t.rows[3]).toEqual(["PX-1205", "Gasket set", "set", "", "$42.00"]);
    expect(t.rows[0]).toEqual(["PX-1001", "Impeller, bronze", "each", "2", "$1,250.00"]);
    expect(t.confidence).toBeGreaterThanOrEqual(LOW_CONFIDENCE);
  });

  it("wrapped cells are joined into one cell, and the page is flagged for layer 2", async () => {
    const [t] = tables(await load("wrapped-cells.pdf"));
    if (!t) throw new Error("no table");
    expect(t.header).toEqual(["ID", "Requirement", "Owner", "Due"]);
    expect(t.rows).toEqual([
      ["R-1", "Encrypt all customer files at rest using the managed key service.", "Security", "2026-03-01"],
      [
        "R-2",
        "Retain audit logs for seven years and make them searchable by account id and date range.",
        "Platform",
        "2026-04-15",
      ],
      ["R-3", "Single sign-on for staff.", "IT", "2026-02-10"],
      [
        "R-4",
        "Export monthly usage to the finance warehouse before the third working day of each month.",
        "Data",
        "2026-05-30",
      ],
    ]);
    expect(t.parts.reasons).toContain("wrapped cells");
    expect(t.confidence).toBeLessThan(LOW_CONFIDENCE);
  });

  it("a table split over two pages: the second part gets the first part's header", async () => {
    const pages = await load("two-page-table.pdf");
    expect(pages).toHaveLength(2);
    const [first, second] = tables(pages);
    if (!first || !second) throw new Error("expected two tables");
    expect(first.continued).toBe(false);
    expect(second.continued).toBe(true);
    expect(second.header).toEqual(["Warehouse", "Month", "Units", "Returns", "Net"]);
    // No row is lost or duplicated at the page break: 4 warehouses x 12 months.
    expect(first.rows.length + second.rows.length).toBe(48);
    expect(first.rows.at(-1)).toEqual(["Glasgow", "Jun", "1389", "14", "1375"]);
    expect(second.rows[0]).toEqual(["Glasgow", "Jul", "1412", "17", "1395"]);
    expect(second.confidence).toBeGreaterThanOrEqual(LOW_CONFIDENCE);
  });

  it("plain prose has no tables", async () => {
    const pages = await load("prose.pdf");
    expect(tables(pages)).toHaveLength(0);
    expect(pages[0]?.blocks).toHaveLength(1);
  });

  it("known weakness: a merged group header is not understood, but confidence is low", async () => {
    const [t] = tables(await load("merged-header.pdf"));
    if (!t) throw new Error("no table");
    // Layer 1 uses the group header line ("Revenue", "Headcount") as the header row, so the
    // real column names end up as the first data row. Layer 2 must fix this page.
    expect(t.header).toEqual(["", "Revenue", "", "Headcount", ""]);
    expect(t.rows[0]).toEqual(["Segment", "2024", "2025", "2024", "2025"]);
    expect(t.confidence).toBeLessThan(LOW_CONFIDENCE);
  });
});

// Synthetic pages for cases that are awkward to draw with pdfkit.
function item(str: string, x: number, y: number, fontSize = 10): TextItem {
  // Helvetica averages about half an em per character.
  return { str, x, y, width: str.length * fontSize * 0.5, fontSize };
}
function page(items: TextItem[]): PageText {
  return { pageNo: 1, width: 595, height: 842, items };
}

describe("layer 1 table detection on synthetic pages", () => {
  it("two-column page layout looks like a table, but scores low because cells read like prose", () => {
    const left = [
      "The committee met on Tuesday to review the",
      "budget for the coming year and agreed that",
      "spending on travel would be held at last",
      "year's level while training costs would rise",
    ];
    const right = [
      "Members also discussed the new office lease",
      "and asked the facilities team to report back",
      "with three options before the next meeting",
      "including a review of the parking contract",
    ];
    const items = left.flatMap((t, i) => [item(t, 50, 100 + i * 12), item(right[i] ?? "", 320, 100 + i * 12)]);
    const [t] = detectPage(page(items)).blocks.flatMap((b) => (b.kind === "table" ? [b.table] : []));
    if (!t) throw new Error("expected a (false positive) table");
    expect(t.parts.reasons).toContain("cells read like prose");
    expect(t.confidence).toBeLessThan(LOW_CONFIDENCE);
  });

  it("a cell that is split into several text items is still one cell", () => {
    const items = [
      item("Name", 50, 100),
      item("Score", 300, 100),
      item("Ada", 50, 120),
      item("Lovelace", 68, 120),
      item("98", 300, 120),
      item("Alan", 50, 140),
      item("Turing", 73, 140),
      item("97", 300, 140),
    ];
    const blocks = detectPage(page(items)).blocks;
    const t = blocks[0]?.kind === "table" ? blocks[0].table : undefined;
    expect(t?.rows).toEqual([
      ["Ada Lovelace", "98"],
      ["Alan Turing", "97"],
    ]);
  });

  it("needs at least three lines", () => {
    const items = [item("A", 50, 100), item("1", 300, 100), item("B", 50, 120), item("2", 300, 120)];
    expect(detectPage(page(items)).blocks.every((b) => b.kind === "text")).toBe(true);
  });

  it("escapes pipes in cells", () => {
    expect(tableToMarkdown({ header: ["a|b", "c"], rows: [["1", "x | y"]] })).toBe(
      "| a\\|b | c |\n| --- | --- |\n| 1 | x \\| y |",
    );
  });

  it("recognises numbers, money, percentages and ISO dates", () => {
    for (const s of ["1,204.5", "$1,250.00", "(42)", "-3.5%", "2026-03-01", "98", ".5"]) {
      expect(isNumeric(s), s).toBe(true);
    }
    for (const s of ["PX-1001", "Q1", "each", "6205-2RS"]) expect(isNumeric(s), s).toBe(false);
  });
});
