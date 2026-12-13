import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { requeueInterruptedVersions } from "../data/ingest-queue";
import { createUser } from "../data/users";
import { createUploadedDocument, getDocumentWithStatus, listChunks, listPages } from "../data/versions";
import { closePool } from "../db/pool";
import { ensureVectorIndex, vectorIndexName } from "../db/vector-index";
import { createLogger } from "../logger";
import { createProviders } from "../providers";
import { testConfig, truncateAll, useTestPool } from "../../test/db";
import { fakeRender, FakeEmbedding, FakeVision } from "../../test/fakes";
import { makeTableHeavyPdf } from "../../test/large-pdf";
import { processVersion, type IngestDeps } from "./pipeline";
import { IngestWorker } from "./worker";

const log = createLogger("silent");
const fixtures = join(import.meta.dirname, "..", "..", "test", "fixtures", "tables");
const fixture = (name: string): Buffer => readFileSync(join(fixtures, `${name}.pdf`));

/** What a correct transcription of the merged-header fixture looks like. */
const MERGED_OK = [
  "# Revenue and headcount by segment",
  "",
  "| Segment | Revenue 2024 | Revenue 2025 | Headcount 2024 | Headcount 2025 |",
  "| --- | ---: | ---: | ---: | ---: |",
  "| Consumer | 4,210 | 4,655 | 310 | 322 |",
  "| Enterprise | 6,980 | 7,402 | 415 | 431 |",
  "| Public sector | 1,120 | 1,305 | 98 | 104 |",
].join("\n");

let userId: string;

async function upload(bytes: Buffer, fileName = "doc.pdf", mimeType = "application/pdf"): Promise<{ documentId: string; versionId: string }> {
  return createUploadedDocument(userId, {
    title: fileName,
    fileName,
    mimeType,
    bytes,
    sha256: createHash("sha256").update(bytes).digest(),
  });
}

async function claim(versionId: string): Promise<void> {
  await useTestPool().query("UPDATE document_versions SET status = 'processing', stage = 'reading' WHERE id = $1", [versionId]);
}

function deps(overrides: Partial<IngestDeps> = {}): IngestDeps {
  return {
    vision: new FakeVision(() => MERGED_OK),
    embedding: new FakeEmbedding(),
    renderPage: fakeRender,
    log,
    ...overrides,
  };
}

beforeAll(async () => {
  useTestPool();
  await ensureVectorIndex(8, log);
});
afterAll(async () => {
  await closePool();
});
beforeEach(async () => {
  await truncateAll();
  userId = (await createUser("ingest@example.com", "x")).id;
});

describe("ingestion pipeline", () => {
  it("processes a table over two pages: ready, current, header in every table chunk, embedded", async () => {
    const { documentId, versionId } = await upload(fixture("two-page-table"));
    await claim(versionId);
    await processVersion(userId, versionId, deps());

    const doc = await getDocumentWithStatus(userId, documentId);
    expect(doc?.currentVersionId).toBe(versionId);
    expect(doc?.latest).toMatchObject({ status: "ready", stage: null, pageCount: 2, pagesDone: 2, errorCode: null });

    const chunks = await listChunks(userId, versionId);
    const tables = chunks.filter((c) => c.kind === "table");
    expect(tables.length).toBeGreaterThanOrEqual(2);
    expect(new Set(tables.map((c) => c.pageNo))).toEqual(new Set([1, 2]));
    const headerLine = tables[0]?.content.split("\n").find((l) => l.startsWith("|"));
    for (const t of tables) expect(t.content).toContain(headerLine);
    // Every data row of the 48-row table is in exactly one chunk.
    const bodyRows = tables.flatMap((t) => t.content.split("\n").filter((l) => l.startsWith("|")).slice(2));
    expect(bodyRows).toHaveLength(48);
    expect(chunks.every((c) => c.embeddingDims === 8 && c.embeddingModel === "fake-embed")).toBe(true);
  });

  it("uses an accepted layer 2 transcription for the merged-header table", async () => {
    const { versionId } = await upload(fixture("merged-header"));
    await claim(versionId);
    const vision = new FakeVision(() => MERGED_OK);
    await processVersion(userId, versionId, deps({ vision }));

    expect(vision.pagesSeen).toHaveLength(1);
    const [page] = await listPages(userId, versionId);
    expect(page).toMatchObject({ layer2: "accepted", transcription: MERGED_OK });
    const table = (await listChunks(userId, versionId)).find((c) => c.kind === "table");
    expect(table?.content).toContain("| Segment | Revenue 2024 | Revenue 2025 | Headcount 2024 | Headcount 2025 |");
  });

  it("rejects a transcription with an invented number and keeps layer 1", async () => {
    const { versionId } = await upload(fixture("merged-header"));
    await claim(versionId);
    await processVersion(userId, versionId, deps({ vision: new FakeVision(() => MERGED_OK.replace("4,655", "4,565")) }));

    const [page] = await listPages(userId, versionId);
    expect(page?.layer2).toBe("rejected");
    expect(page?.layer2Detail).toMatchObject({ invented: ["4565"], dropped: ["4655"] });
    const table = (await listChunks(userId, versionId)).find((c) => c.kind === "table");
    expect(table?.content).not.toContain("4,565");
    expect(table?.content).toContain("4,655");
  });

  it("keeps layer 1 and flags the page when the vision model is unavailable", async () => {
    const { documentId, versionId } = await upload(fixture("wrapped-cells"));
    await claim(versionId);
    const noKey = createProviders(testConfig());
    await processVersion(userId, versionId, deps({ vision: noKey.vision }));

    expect((await getDocumentWithStatus(userId, documentId))?.latest?.status).toBe("ready");
    const [page] = await listPages(userId, versionId);
    expect(page).toMatchObject({ layer2: "unavailable", layer2Detail: { errorCode: "not_configured" } });
  });

  it("fails clearly with not_configured when no embedding key is set, before any vision call", async () => {
    const { documentId, versionId } = await upload(fixture("merged-header"));
    await claim(versionId);
    const vision = new FakeVision(() => MERGED_OK);
    await processVersion(userId, versionId, deps({ vision, embedding: createProviders(testConfig()).embedding }));

    const doc = await getDocumentWithStatus(userId, documentId);
    expect(doc?.currentVersionId).toBeNull();
    expect(doc?.latest).toMatchObject({ status: "failed", errorCode: "not_configured" });
    expect(doc?.latest?.error).toMatch(/OPENAI_API_KEY is not set/);
    expect(vision.pagesSeen).toHaveLength(0);
  });

  it("a broken PDF fails with a readable error", async () => {
    const { documentId, versionId } = await upload(Buffer.from("%PDF-1.7\nthis is not really a pdf"));
    await claim(versionId);
    await processVersion(userId, versionId, deps());
    expect((await getDocumentWithStatus(userId, documentId))?.latest).toMatchObject({
      status: "failed",
      errorCode: "unreadable",
    });
  });

  it("ingests markdown uploads with their tables", async () => {
    const md = Buffer.from("# Notes\n\nPrices\n\n| Item | Price |\n| --- | --- |\n| Tea | 3 |\n");
    const { versionId } = await upload(md, "notes.md", "text/markdown");
    await claim(versionId);
    await processVersion(userId, versionId, deps());
    const chunks = await listChunks(userId, versionId);
    expect(chunks.map((c) => c.kind)).toEqual(["text", "table"]);
    expect(chunks[1]?.content).toBe("Prices\n\n| Item | Price |\n| --- | --- |\n| Tea | 3 |");
  });

  it("processes a 100-page table-heavy PDF with progress visible while it runs", async () => {
    const pdf = await makeTableHeavyPdf(100, 10);
    const { documentId, versionId } = await upload(pdf, "big.pdf");
    const seen = new Set<string>();
    let polling = true;
    const poller = (async () => {
      while (polling) {
        const latest = (await getDocumentWithStatus(userId, documentId))?.latest;
        if (latest) seen.add(`${latest.stage ?? latest.status}:${latest.pagesDone}/${latest.pageCount ?? "?"}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    })();
    const vision = new FakeVision((text) => text); // echoes the text layer: passes the number check
    const worker = new IngestWorker(deps({ vision }));
    const started = Date.now();
    expect(await worker.drain()).toBe(1);
    const ms = Date.now() - started;
    polling = false;
    await poller;

    const doc = await getDocumentWithStatus(userId, documentId);
    expect(doc?.latest).toMatchObject({ status: "ready", pageCount: 100, pagesDone: 100 });
    // Every 10th page has wrapped cells: exactly those go to layer 2.
    expect(vision.pagesSeen).toHaveLength(10);
    const pages = await listPages(userId, versionId);
    expect(pages.filter((p) => p.layer2 !== null).map((p) => p.pageNo)).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    // Progress was observable mid-run: several distinct reading states, then embedding.
    const reading = [...seen].filter((s) => s.startsWith("reading:"));
    expect(reading.length).toBeGreaterThan(3);
    const chunks = await listChunks(userId, versionId);
    expect(chunks.every((c) => c.embeddingDims === 8)).toBe(true);
    expect(ms).toBeLessThan(60_000);
  }, 90_000);
});

describe("worker recovery", () => {
  it("requeues a version left processing by a restart and clears its partial pages", async () => {
    const { versionId } = await upload(fixture("prose"));
    await claim(versionId);
    await useTestPool().query("UPDATE document_versions SET pages_done = 1, page_count = 1 WHERE id = $1", [versionId]);
    await useTestPool().query("INSERT INTO pages (version_id, user_id, page_no, text) VALUES ($1, $2, 1, 'partial')", [
      versionId,
      userId,
    ]);

    expect(await requeueInterruptedVersions()).toBe(1);
    const { rows } = await useTestPool().query<{ status: string; pages_done: number }>(
      "SELECT status, pages_done FROM document_versions WHERE id = $1",
      [versionId],
    );
    expect(rows[0]).toEqual({ status: "queued", pages_done: 0 });
    expect(await listPages(userId, versionId)).toEqual([]);

    const worker = new IngestWorker(deps());
    expect(await worker.drain()).toBe(1);
    const again = await useTestPool().query<{ status: string }>("SELECT status FROM document_versions WHERE id = $1", [versionId]);
    expect(again.rows[0]?.status).toBe("ready");
  });
});

describe("similarity query over ingested chunks", () => {
  it("finds a chunk by its own embedding, through the per-dimension HNSW index", async () => {
    const { versionId } = await upload(fixture("two-page-table"));
    await claim(versionId);
    const embedding = new FakeEmbedding();
    await processVersion(userId, versionId, deps({ embedding }));
    const chunks = await listChunks(userId, versionId);
    const target = chunks[1];
    if (!target) throw new Error("expected chunks");
    const [vector] = await embedding.embed([target.content]);
    const query = `[${(vector ?? []).join(",")}]`;
    const sql = `SELECT c.ordinal, 1 - (c.embedding::vector(8) <=> $2::vector(8)) AS similarity
                   FROM chunks c JOIN documents d ON d.current_version_id = c.version_id AND d.user_id = c.user_id
                  WHERE c.user_id = $1 AND c.embedding_dims = 8
                  ORDER BY c.embedding::vector(8) <=> $2::vector(8) LIMIT 3`;
    const { rows } = await useTestPool().query<{ ordinal: number; similarity: number }>(sql, [userId, query]);
    expect(rows[0]?.ordinal).toBe(target.ordinal);
    expect(rows[0]?.similarity).toBeCloseTo(1, 5);

    // The index serves nearest-neighbour order on this dimension (forced, since the table is
    // tiny). With the per-user filter the planner may instead use the user_id index and an
    // exact sort, which is correct and cheap for one user's chunks (docs/table-extraction.md).
    const client = await useTestPool().connect();
    try {
      await client.query("BEGIN; SET LOCAL enable_seqscan = off");
      const plan = await client.query<{ "QUERY PLAN": string }>(
        "EXPLAIN SELECT ordinal FROM chunks WHERE embedding_dims = 8 ORDER BY embedding::vector(8) <=> $1::vector(8) LIMIT 3",
        [query],
      );
      expect(plan.rows.map((r) => r["QUERY PLAN"]).join("\n")).toContain(vectorIndexName(8));
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});

describe("vector index", () => {
  it("creates one HNSW expression index per dimension, idempotently", async () => {
    await ensureVectorIndex(8, log);
    const { rows } = await useTestPool().query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE indexname = $1",
      [vectorIndexName(8)],
    );
    expect(rows[0]?.indexdef).toMatch(/USING hnsw \(\(\(embedding\)::vector\(8\)\) vector_cosine_ops\) WHERE \(embedding_dims = 8\)/);
  });
});
