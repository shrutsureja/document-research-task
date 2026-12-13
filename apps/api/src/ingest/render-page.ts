import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/** Render scale: 2x PDF points (144 dpi) keeps small table text readable for a vision model. */
const SCALE = 2;
/** Longest side cap in pixels, so huge pages don't produce huge images. */
const MAX_SIDE = 2000;

// The 14 standard PDF fonts (Helvetica, Times, ...) ship with pdfjs-dist. Without them, a
// container with no system fonts would render pages with no text.
const STANDARD_FONTS = `${join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts")}/`;

/** Renders one PDF page (1-based) to a PNG. */
export async function renderPagePng(bytes: Uint8Array, pageNo: number): Promise<Buffer> {
  const task = getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: STANDARD_FONTS, verbosity: 0 });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(pageNo);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(SCALE, MAX_SIDE / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // pdfjs types its canvas as the DOM one; @napi-rs/canvas implements the same 2D API.
    const params = { canvas, canvasContext: ctx, viewport } as unknown as Parameters<typeof page.render>[0];
    await page.render(params).promise;
    page.cleanup();
    return canvas.toBuffer("image/png");
  } finally {
    await task.destroy();
  }
}
