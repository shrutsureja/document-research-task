// Test helper: builds a table-heavy PDF in memory (pdfkit, standard Helvetica, nothing
// downloaded). Each page has a heading, a paragraph and a 20-row numeric table; every
// `wrappedEvery`-th page instead has a table with wrapped description cells, which layer 1
// scores below the cutoff, so those pages go to layer 2.
import PDFDocument from "pdfkit";

const FIXED_DATE = new Date("2026-01-01T00:00:00Z");

export async function makeTableHeavyPdf(pages: number, wrappedEvery = 10): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    margin: 50,
    info: { Title: "large fixture", CreationDate: FIXED_DATE, ModDate: FIXED_DATE },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  for (let p = 1; p <= pages; p++) {
    if (p > 1) doc.addPage();
    doc.font("Helvetica-Bold").fontSize(14).text(`Section ${p}: regional results`, 50, 50);
    doc
      .font("Helvetica")
      .fontSize(10)
      .text(`This page reports figures for region ${p}. All amounts are in thousands.`, 50, 80, { width: 495 });
    doc.font("Helvetica-Bold").fontSize(10).text(`Table ${p}: Units and revenue by product`, 50, 110);
    const wrapped = p % wrappedEvery === 0;
    const cols = wrapped
      ? [
          { x: 50, w: 60, align: "left" as const },
          { x: 120, w: 170, align: "left" as const },
          { x: 310, w: 60, align: "right" as const },
          { x: 390, w: 80, align: "right" as const },
        ]
      : [
          { x: 50, w: 150, align: "left" as const },
          { x: 220, w: 80, align: "right" as const },
          { x: 320, w: 80, align: "right" as const },
          { x: 420, w: 100, align: "right" as const },
        ];
    const header = wrapped ? ["Code", "Description", "Units", "Revenue"] : ["Product", "Units", "Price", "Revenue"];
    let y = 135;
    const drawRow = (cells: string[], bold: boolean): void => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);
      let height = 0;
      cells.forEach((cell, i) => {
        const c = cols[i];
        if (!c) return;
        doc.text(cell, c.x, y, { width: c.w, align: c.align });
        height = Math.max(height, doc.heightOfString(cell, { width: c.w }));
      });
      y += height + 8;
    };
    drawRow(header, true);
    const rows = wrapped ? 8 : 20;
    for (let r = 1; r <= rows; r++) {
      const units = (p * 37 + r * 11) % 900 + 10;
      const price = ((p + r) % 40) + 5;
      if (wrapped) {
        drawRow(
          [`P${p}-${r}`, `Product ${r} for region ${p}, standard edition with extended support`, String(units), (units * price).toLocaleString("en-US")],
          false,
        );
      } else {
        drawRow([`Product ${r}`, String(units), `${price}.00`, (units * price).toLocaleString("en-US")], false);
      }
    }
  }
  doc.end();
  return done;
}
