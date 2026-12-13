/**
 * Generates the PDF fixtures for the layer 1 table detection tests.
 * Run: pnpm --filter @app/api fixtures:tables
 * Output: apps/api/test/fixtures/tables/*.pdf (committed, so tests need no generation step).
 *
 * Uses only the standard Helvetica font that ships with pdfkit, so nothing is downloaded.
 */
import { createWriteStream, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "tables");
mkdirSync(outDir, { recursive: true });

type Align = "left" | "right" | "center";
interface Column {
  header: string;
  width: number;
  align: Align;
}
interface TableOptions {
  x: number;
  y: number;
  columns: Column[];
  rows: string[][];
  bordered: boolean;
  fontSize?: number;
  padding?: number;
  /** Draw the header row. Off for the continuation part of a table split across pages. */
  header?: boolean;
}

const FIXED_DATE = new Date("2026-01-01T00:00:00Z");

function newDoc(): PDFKit.PDFDocument {
  return new PDFDocument({
    size: "A4",
    margin: 50,
    info: { Title: "fixture", Author: "fixtures", CreationDate: FIXED_DATE, ModDate: FIXED_DATE },
  });
}

function save(doc: PDFKit.PDFDocument, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const stream = createWriteStream(join(outDir, name));
    stream.on("finish", () => resolve());
    stream.on("error", reject);
    doc.pipe(stream);
    doc.end();
  });
}

/** Draws a table and returns the y below it. Cells wrap inside their column width. */
function drawTable(doc: PDFKit.PDFDocument, opts: TableOptions): number {
  const fontSize = opts.fontSize ?? 10;
  const pad = opts.padding ?? 4;
  let y = opts.y;
  const allRows = opts.header === false ? opts.rows : [opts.columns.map((c) => c.header), ...opts.rows];
  allRows.forEach((row, rowIdx) => {
    const isHeader = opts.header !== false && rowIdx === 0;
    doc.font(isHeader ? "Helvetica-Bold" : "Helvetica").fontSize(fontSize);
    const heights = row.map((cell, i) => {
      const col = opts.columns[i];
      if (!col) throw new Error("row wider than columns");
      return doc.heightOfString(cell, { width: col.width - 2 * pad });
    });
    const rowHeight = Math.max(...heights) + 2 * pad;
    let x = opts.x;
    row.forEach((cell, i) => {
      const col = opts.columns[i];
      if (!col) throw new Error("row wider than columns");
      doc.text(cell, x + pad, y + pad, { width: col.width - 2 * pad, align: col.align });
      if (opts.bordered) doc.rect(x, y, col.width, rowHeight).lineWidth(0.5).stroke();
      x += col.width;
    });
    y += rowHeight;
  });
  return y;
}

function heading(doc: PDFKit.PDFDocument, text: string, y?: number): void {
  doc.font("Helvetica-Bold").fontSize(14);
  if (y === undefined) doc.text(text);
  else doc.text(text, 50, y);
  doc.moveDown(0.5);
}

function paragraph(doc: PDFKit.PDFDocument, text: string, y?: number): void {
  doc.font("Helvetica").fontSize(10);
  if (y === undefined) doc.text(text, { width: 495 });
  else doc.text(text, 50, y, { width: 495 });
  doc.moveDown(0.5);
}

const LOREM =
  "This report summarises the results for the financial year. The figures below are unaudited and are " +
  "presented for discussion only. Regional teams supplied the numbers in the second week of January, " +
  "and finance reconciled them against the ledger before publication.";

async function borderedNumeric(): Promise<void> {
  const doc = newDoc();
  heading(doc, "Quarterly revenue by region");
  paragraph(doc, LOREM);
  const y = drawTable(doc, {
    x: 50,
    y: doc.y + 10,
    bordered: true,
    columns: [
      { header: "Region", width: 135, align: "left" },
      { header: "Q1", width: 90, align: "right" },
      { header: "Q2", width: 90, align: "right" },
      { header: "Q3", width: 90, align: "right" },
      { header: "Q4", width: 90, align: "right" },
    ],
    rows: [
      ["North America", "1,204.5", "1,310.0", "1,288.2", "1,402.9"],
      ["Europe", "987.1", "1,002.4", "1,015.0", "1,120.6"],
      ["Asia Pacific", "645.3", "702.8", "731.9", "790.4"],
      ["Latin America", "212.0", "198.6", "230.1", "244.7"],
      ["Total", "3,048.9", "3,213.8", "3,265.2", "3,558.6"],
    ],
  });
  paragraph(doc, "Revenue is shown in USD thousands. Q4 includes the December promotion.", y + 16);
  await save(doc, "bordered-numeric.pdf");
}

async function borderlessAligned(): Promise<void> {
  const doc = newDoc();
  heading(doc, "Parts list");
  paragraph(doc, "Parts ordered for the pump station refit. Quantities are per station.");
  const y = drawTable(doc, {
    x: 50,
    y: doc.y + 10,
    bordered: false,
    columns: [
      { header: "Part no.", width: 80, align: "left" },
      { header: "Description", width: 180, align: "left" },
      { header: "Unit", width: 60, align: "left" },
      { header: "Qty", width: 60, align: "right" },
      { header: "Unit price", width: 100, align: "right" },
    ],
    rows: [
      ["PX-1001", "Impeller, bronze", "each", "2", "$1,250.00"],
      ["PX-1002", "Mechanical seal kit", "kit", "4", "$310.50"],
      ["PX-1100", "Bearing, 6205-2RS", "each", "8", "$18.75"],
      ["PX-1205", "Gasket set", "set", "", "$42.00"],
      ["PX-2010", "Motor coupling", "each", "1", "$96.40"],
      ["PX-3001", "Anchor bolts M16", "box", "3", "$27.90"],
    ],
  });
  paragraph(doc, "The gasket set quantity is to be confirmed by the site engineer.", y + 16);
  await save(doc, "borderless-aligned.pdf");
}

async function wrappedCells(): Promise<void> {
  const doc = newDoc();
  heading(doc, "Open requirements");
  const y = drawTable(doc, {
    x: 50,
    y: doc.y + 10,
    bordered: true,
    columns: [
      { header: "ID", width: 50, align: "left" },
      { header: "Requirement", width: 240, align: "left" },
      { header: "Owner", width: 100, align: "left" },
      { header: "Due", width: 90, align: "right" },
    ],
    rows: [
      ["R-1", "Encrypt all customer files at rest using the managed key service.", "Security", "2026-03-01"],
      ["R-2", "Retain audit logs for seven years and make them searchable by account id and date range.", "Platform", "2026-04-15"],
      ["R-3", "Single sign-on for staff.", "IT", "2026-02-10"],
      ["R-4", "Export monthly usage to the finance warehouse before the third working day of each month.", "Data", "2026-05-30"],
    ],
  });
  paragraph(doc, "Dates are targets, not commitments.", y + 16);
  await save(doc, "wrapped-cells.pdf");
}

async function twoPageTable(): Promise<void> {
  const doc = newDoc();
  heading(doc, "Monthly shipments by warehouse");
  paragraph(doc, "Units shipped per warehouse per month. The table continues on the next page.");
  const columns: Column[] = [
    { header: "Warehouse", width: 125, align: "left" },
    { header: "Month", width: 90, align: "left" },
    { header: "Units", width: 90, align: "right" },
    { header: "Returns", width: 90, align: "right" },
    { header: "Net", width: 90, align: "right" },
  ];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const warehouses = ["Leeds", "Bristol", "Glasgow", "Cardiff"];
  const rows: string[][] = [];
  warehouses.forEach((w, wi) => {
    months.forEach((m, mi) => {
      const units = 1000 + wi * 137 + mi * 23;
      const returns = 10 + ((wi * 7 + mi * 3) % 25);
      rows.push([w, m, String(units), String(returns), String(units - returns)]);
    });
  });
  const firstPage = rows.slice(0, 30);
  const secondPage = rows.slice(30);
  drawTable(doc, { x: 50, y: doc.y + 10, bordered: false, columns, rows: firstPage });
  doc.addPage();
  // The continuation has no repeated header row: the harder, common case.
  const y = drawTable(doc, { x: 50, y: 50, bordered: false, columns, rows: secondPage, header: false });
  paragraph(doc, "Net equals units minus returns.", y + 16);
  await save(doc, "two-page-table.pdf");
}

async function prose(): Promise<void> {
  const doc = newDoc();
  heading(doc, "Travel policy");
  paragraph(doc, LOREM);
  paragraph(
    doc,
    "Staff should book travel through the approved agency at least fourteen days before departure. " +
      "Economy class is the default for flights under six hours. Hotel bookings should stay within the " +
      "nightly limit for the destination city, which is published on the intranet and reviewed each April.",
  );
  heading(doc, "Expenses");
  paragraph(
    doc,
    "Receipts are required for every claim above 25 pounds. Claims must be submitted within 30 days of " +
      "the trip. Meals are reimbursed at cost up to the daily allowance; alcohol is not reimbursed. " +
      "Mileage for private cars is paid at the rate set by the finance team for the current tax year.",
  );
  await save(doc, "prose.pdf");
}

/**
 * Known hard case: a header cell that spans two columns ("Revenue" over "2024" and "2025").
 * The v2 file is the same table with changed Enterprise 2025 figures, for the new-version
 * end-to-end check (docs/data-lifecycle.md).
 */
async function mergedHeader(name = "merged-header.pdf", enterprise = ["6,980", "7,402", "415", "431"]): Promise<void> {
  const doc = newDoc();
  heading(doc, "Revenue and headcount by segment");
  const x = 50;
  let y = doc.y + 10;
  doc.font("Helvetica-Bold").fontSize(10);
  // Spanning group header row.
  doc.text("Revenue", x + 150, y, { width: 200, align: "center" });
  doc.text("Headcount", x + 350, y, { width: 140, align: "center" });
  y += 16;
  drawTable(doc, {
    x,
    y,
    bordered: false,
    columns: [
      { header: "Segment", width: 150, align: "left" },
      { header: "2024", width: 100, align: "right" },
      { header: "2025", width: 100, align: "right" },
      { header: "2024", width: 70, align: "right" },
      { header: "2025", width: 70, align: "right" },
    ],
    rows: [
      ["Consumer", "4,210", "4,655", "310", "322"],
      ["Enterprise", ...enterprise],
      ["Public sector", "1,120", "1,305", "98", "104"],
    ],
  });
  await save(doc, name);
}

await borderedNumeric();
await borderlessAligned();
await wrappedCells();
await twoPageTable();
await prose();
await mergedHeader();
await mergedHeader("merged-header-v2.pdf", ["6,980", "8,150", "415", "452"]);
process.stdout.write(`fixtures written to ${outDir}\n`);
