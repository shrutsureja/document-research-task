import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { addVersion, createUploadedDocument } from "../data/versions";
import { closePool } from "../db/pool";
import { processVersion } from "../ingest/pipeline";
import { createLogger } from "../logger";
import { testConfig, truncateAll, useTestPool } from "../../test/db";
import { BowEmbedding, fakeRender, FakeVision, ScriptedChat } from "../../test/fakes";

const log = createLogger("silent");
const embedding = new BowEmbedding();
const app = createApp(testConfig(), log, { providers: { chat: new ScriptedChat("", () => "", () => ""), embedding } });
const fixture = (name: string): Buffer => readFileSync(join(__dirname, "../../test/fixtures/tables", name));

function file(fileName: string, mimeType: string, bytes: Buffer): { fileName: string; mimeType: string; bytes: Buffer; sha256: Buffer } {
  return { fileName, mimeType, bytes, sha256: createHash("sha256").update(bytes).digest() };
}

async function signIn(email: string): Promise<{ sid: string; id: string }> {
  const res = await request(app).post("/api/auth/signup").send({ email, password: "correct horse battery" }).expect(201);
  const sid = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
  const me = await request(app).get("/api/auth/me").set("Cookie", sid);
  return { sid, id: me.body.user.id as string };
}

async function process(userId: string, versionId: string): Promise<void> {
  await useTestPool().query("UPDATE document_versions SET status = 'processing' WHERE id = $1", [versionId]);
  await processVersion(userId, versionId, { vision: new FakeVision(() => ""), embedding, renderPage: fakeRender, log });
}

beforeAll(() => {
  useTestPool();
});
beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await closePool();
});

describe("GET /api/docs/:id/versions/:n/pages/:p", () => {
  it("shows the owner a PDF page as an image; another user gets 404 for the page and the image", async () => {
    const owner = await signIn("owner@example.com");
    const doc = await createUploadedDocument(owner.id, { ...file("two-page-table.pdf", "application/pdf", fixture("two-page-table.pdf")), title: "two-page" });
    await process(owner.id, doc.versionId);
    const base = `/api/docs/${doc.documentId}/versions/1/pages`;

    const page = await request(app).get(`${base}/2`).set("Cookie", owner.sid).expect(200);
    expect(page.body).toEqual({
      documentId: doc.documentId,
      documentTitle: "two-page",
      versionNo: 1,
      current: true,
      pageNo: 2,
      pageCount: 2,
      hasImage: true,
      text: null,
    });
    const image = await request(app).get(`${base}/2/image`).set("Cookie", owner.sid).expect(200);
    expect(image.headers["content-type"]).toBe("image/png");
    expect((image.body as Buffer).subarray(1, 4).toString()).toBe("PNG");

    const other = await signIn("other@example.com");
    await request(app).get(`${base}/2`).set("Cookie", other.sid).expect(404);
    await request(app).get(`${base}/2/image`).set("Cookie", other.sid).expect(404);
    await request(app).get(`${base}/2`).expect(401);
    // No such page or version, or a malformed id: 404 too.
    await request(app).get(`${base}/3`).set("Cookie", owner.sid).expect(404);
    await request(app).get(`/api/docs/${doc.documentId}/versions/2/pages/1`).set("Cookie", owner.sid).expect(404);
    await request(app).get(`/api/docs/not-a-uuid/versions/1/pages/1`).set("Cookie", owner.sid).expect(404);
  });

  it("a text file has no page image: its page text comes instead", async () => {
    const owner = await signIn("owner@example.com");
    const md = Buffer.from("# Notes\n\nGlasgow office opened in 2019.");
    const doc = await createUploadedDocument(owner.id, { ...file("notes.md", "text/markdown", md), title: "notes" });
    await process(owner.id, doc.versionId);
    const page = await request(app).get(`/api/docs/${doc.documentId}/versions/1/pages/1`).set("Cookie", owner.sid).expect(200);
    expect(page.body).toMatchObject({ hasImage: false, pageCount: 1 });
    expect(page.body.text).toContain("Glasgow office opened in 2019.");
    await request(app).get(`/api/docs/${doc.documentId}/versions/1/pages/1/image`).set("Cookie", owner.sid).expect(404);
  });

  it("a replaced version's pages are gone; a processing version's pages aren't shown yet", async () => {
    const owner = await signIn("owner@example.com");
    const doc = await createUploadedDocument(owner.id, { ...file("merged-header.pdf", "application/pdf", fixture("merged-header.pdf")), title: "merged" });
    await process(owner.id, doc.versionId);
    const v2 = await addVersion(owner.id, doc.documentId, file("merged-header-v2.pdf", "application/pdf", fixture("merged-header-v2.pdf")));
    if (!v2) throw new Error("no v2");
    await request(app).get(`/api/docs/${doc.documentId}/versions/2/pages/1`).set("Cookie", owner.sid).expect(404);
    await process(owner.id, v2.versionId);
    await request(app).get(`/api/docs/${doc.documentId}/versions/1/pages/1`).set("Cookie", owner.sid).expect(404);
    await request(app).get(`/api/docs/${doc.documentId}/versions/1/pages/1/image`).set("Cookie", owner.sid).expect(404);
    const page = await request(app).get(`/api/docs/${doc.documentId}/versions/2/pages/1`).set("Cookie", owner.sid).expect(200);
    expect(page.body).toMatchObject({ versionNo: 2, current: true });
  });
});
