import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/** One run of text on a page, in PDF points with the origin at the top-left. */
export interface TextItem {
  str: string;
  /** Left edge. */
  x: number;
  /** Baseline, measured down from the top of the page. */
  y: number;
  width: number;
  /** Font size, from the text matrix. */
  fontSize: number;
}

export interface PageText {
  pageNo: number;
  width: number;
  height: number;
  items: TextItem[];
}

export class PdfReadError extends Error {
  constructor(
    message: string,
    readonly code: "encrypted" | "invalid",
  ) {
    super(message);
    this.name = "PdfReadError";
  }
}

/**
 * Reads every page's text items with positions. No rendering, no AI.
 * Empty and whitespace-only items are dropped.
 */
export async function extractPages(bytes: Uint8Array): Promise<PageText[]> {
  // pdfjs takes ownership of (detaches) the buffer it gets, so hand it a copy.
  const task = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err: unknown) {
    const name = err instanceof Error ? err.name : "";
    if (name === "PasswordException") throw new PdfReadError("The PDF is encrypted.", "encrypted");
    throw new PdfReadError("The file could not be read as a PDF.", "invalid");
  }
  try {
    const pages: PageText[] = [];
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
      const page = await doc.getPage(pageNo);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const raw of content.items) {
        if (!("str" in raw) || raw.str.trim() === "") continue;
        const [a, b, , , e, f] = raw.transform as number[];
        if (a === undefined || b === undefined || e === undefined || f === undefined) continue;
        items.push({
          str: raw.str,
          x: e,
          y: viewport.height - f,
          width: raw.width,
          fontSize: Math.hypot(a, b),
        });
      }
      pages.push({ pageNo, width: viewport.width, height: viewport.height, items });
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
