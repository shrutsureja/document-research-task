import { readFileSync } from "node:fs";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { closePool } from "../db/pool";
import { createLogger } from "../logger";
import { testConfig, truncateAll, useTestPool } from "../../test/db";

let wakes = 0;
const app = createApp(testConfig(), createLogger("silent"), { onUploaded: () => void wakes++ });
const pdf = readFileSync(join(import.meta.dirname, "..", "..", "test", "fixtures", "tables", "prose.pdf"));

async function signUp(email: string): Promise<string> {
  const res = await request(app).post("/api/auth/signup").send({ email, password: "correct horse battery" }).expect(201);
  const cookies = res.headers["set-cookie"] as unknown as string[];
  return cookies.find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
}

beforeAll(() => {
  useTestPool();
});
afterAll(async () => {
  await closePool();
});
beforeEach(async () => {
  await truncateAll();
  wakes = 0;
});

describe("documents API", () => {
  it("uploads a PDF: 201, queued, bytes stored in Postgres, worker woken", async () => {
    const sid = await signUp("a@example.com");
    const res = await request(app).post("/api/docs").set("Cookie", sid).attach("file", pdf, "Quarterly report.pdf").expect(201);
    expect(res.body.document).toMatchObject({
      title: "Quarterly report",
      currentVersionId: null,
      latest: { status: "queued", versionNo: 1, fileName: "Quarterly report.pdf", byteSize: pdf.length, pagesDone: 0 },
    });
    expect(wakes).toBe(1);
    const { rows } = await useTestPool().query<{ file_bytes: Buffer; mime_type: string }>(
      "SELECT file_bytes, mime_type FROM document_versions",
    );
    expect(rows[0]?.mime_type).toBe("application/pdf");
    expect(rows[0]?.file_bytes.equals(pdf)).toBe(true);

    const list = await request(app).get("/api/docs").set("Cookie", sid).expect(200);
    expect(list.body.documents).toHaveLength(1);
    const one = await request(app).get(`/api/docs/${res.body.document.id as string}`).set("Cookie", sid).expect(200);
    expect(one.body.document.latest.status).toBe("queued");

    // Page detail of the newest version: none yet, then what ingestion recorded, never page text.
    const id = res.body.document.id as string;
    const versionId = res.body.document.latest.id as string;
    const empty = await request(app).get(`/api/docs/${id}/pages`).set("Cookie", sid).expect(200);
    expect(empty.body).toEqual({ versionId, pages: [] });
    await useTestPool().query(
      `INSERT INTO pages (version_id, user_id, page_no, text, table_confidence, layer2)
       SELECT id, user_id, 1, 'secret page text', 0.7, 'accepted' FROM document_versions WHERE id = $1`,
      [versionId],
    );
    const pages = await request(app).get(`/api/docs/${id}/pages`).set("Cookie", sid).expect(200);
    expect(pages.body.pages).toEqual([{ pageNo: 1, tableConfidence: expect.closeTo(0.7, 5) as unknown, layer2: "accepted" }]);
    expect(JSON.stringify(pages.body)).not.toContain("secret page text");
  });

  it("checks the type by content: a renamed binary is 415, whatever its name", async () => {
    const sid = await signUp("a@example.com");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const res = await request(app).post("/api/docs").set("Cookie", sid).attach("file", png, "report.pdf").expect(415);
    expect(res.body.error.code).toBe("unsupported_file");
    await request(app).post("/api/docs").set("Cookie", sid).attach("file", Buffer.from("# hi"), "notes.md").expect(201);
  });

  it("rejects files over 25 MB with 413", async () => {
    const sid = await signUp("a@example.com");
    const big = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(25 * 1024 * 1024)]);
    const res = await request(app).post("/api/docs").set("Cookie", sid).attach("file", big, "big.pdf").expect(413);
    expect(res.body.error.code).toBe("file_too_large");
    const { rows } = await useTestPool().query("SELECT 1 FROM document_versions");
    expect(rows).toHaveLength(0);
  });

  it("needs a session, and another user's document is a 404", async () => {
    await request(app).post("/api/docs").attach("file", pdf, "x.pdf").expect(401);
    const a = await signUp("a@example.com");
    const b = await signUp("b@example.com");
    const res = await request(app).post("/api/docs").set("Cookie", a).attach("file", pdf, "x.pdf").expect(201);
    const id = res.body.document.id as string;
    await request(app).get(`/api/docs/${id}`).set("Cookie", b).expect(404);
    await request(app).get(`/api/docs/${id}/pages`).set("Cookie", b).expect(404);
    await request(app).get("/api/docs/not-a-uuid").set("Cookie", b).expect(404);
    const list = await request(app).get("/api/docs").set("Cookie", b).expect(200);
    expect(list.body.documents).toEqual([]);
  });

  it("rejects a request without a file", async () => {
    const sid = await signUp("a@example.com");
    const res = await request(app).post("/api/docs").set("Cookie", sid).field("other", "x").expect(400);
    expect(res.body.error.code).toBe("bad_upload");
  });
});
