/**
 * Manual check of layer 2 on real fixtures with the configured vision model:
 * render -> transcribePage -> number check, exactly the ingestion code path.
 * Run: pnpm --filter @app/api layer2:check merged-header wrapped-cells
 * Makes one vision call per flagged page. Prints results; never prints config or keys.
 * Fixture content is synthetic, so printing the transcription is fine here.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config";
import { processPdfPage } from "../src/ingest/layer2";
import { extractPages } from "../src/ingest/pdf-pages";
import { renderPagePng } from "../src/ingest/render-page";
import { detectDocument } from "../src/ingest/tables/detect";
import { createLogger } from "../src/logger";
import { createProviders } from "../src/providers";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "tables");

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const { vision } = createProviders(config);
  const log = createLogger("warn");
  for (const name of process.argv.slice(2)) {
    const bytes = readFileSync(join(fixtures, `${name}.pdf`));
    const pages = await extractPages(bytes);
    const layouts = detectDocument(pages);
    for (const [i, page] of pages.entries()) {
      const layout = layouts[i];
      if (!layout) continue;
      const started = performance.now();
      const result = await processPdfPage({ pdfBytes: bytes, page, layout, vision, renderPage: renderPagePng, log });
      console.log(
        JSON.stringify(
          {
            fixture: name,
            page: page.pageNo,
            provider: vision.name,
            model: vision.model,
            layer1Confidence: result.tableConfidence,
            layer2: result.layer2,
            detail: result.detail,
            ms: Math.round(performance.now() - started),
          },
          null,
          2,
        ),
      );
      if (result.transcription !== null) console.log(`--- transcription ---\n${result.transcription}\n---`);
    }
  }
}

main().catch((err: unknown) => {
  const e = err as { name?: string; code?: string; message?: string };
  console.error(JSON.stringify({ error: e.name, code: e.code, message: e.message }));
  process.exit(1);
});
