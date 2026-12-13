import { createHash } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AskEvent, DocumentSummary } from "@app/shared";
import { createApp } from "../app";
import { createChat } from "../data/chats";
import { failInterruptedReembeds } from "../data/ingest-queue";
import { vectorSearch } from "../data/search";
import { createUploadedDocument } from "../data/versions";
import { closePool } from "../db/pool";
import { processVersion } from "../ingest/pipeline";
import { createLogger } from "../logger";
import type { EmbeddingProvider } from "../providers/types";
import { testConfig, truncateAll, useTestPool } from "../../test/db";
import { BowEmbedding, fakeRender, FakeVision, promptSources, ScriptedChat } from "../../test/fakes";
import { ask } from "./ask";
import { REWRITE_SYSTEM } from "./prompt";

/** Same vectors as BowEmbedding, under another model name: what changing EMBEDDING_MODEL looks like. */
class OtherModel extends BowEmbedding {
  override readonly model = "other-model";
}

const log = createLogger("silent");
const FINANCE = "# Revenue\n\n| Segment | Revenue 2025 |\n| --- | --- |\n| Enterprise | 7,402 |";
const chatModel = new ScriptedChat(REWRITE_SYSTEM, () => "", (call) => {
  const label = [...promptSources(call.messages)].find(([, t]) => t.includes("7,402"))?.[0];
  return label ? `Enterprise revenue in 2025 was 7,402 [${label}].` : "Not covered.";
});

async function addDoc(userId: string, name: string, text: string, embedding: EmbeddingProvider): Promise<string> {
  const bytes = Buffer.from(text);
  const { documentId, versionId } = await createUploadedDocument(userId, {
    title: name,
    fileName: `${name}.md`,
    mimeType: "text/markdown",
    bytes,
    sha256: createHash("sha256").update(bytes).digest(),
  });
  await useTestPool().query("UPDATE document_versions SET status = 'processing' WHERE id = $1", [versionId]);
  await processVersion(userId, versionId, { vision: new FakeVision(() => ""), embedding, renderPage: fakeRender, log });
  return documentId;
}

async function askOnce(userId: string, embedding: EmbeddingProvider, question: string): Promise<Extract<AskEvent, { type: "done" }>["message"]> {
  const chat = await createChat(userId, "all", []);
  let done: Extract<AskEvent, { type: "done" }>["message"] | undefined;
  await ask(userId, chat, question, { chat: chatModel, embedding, similarityCutoff: 0.2, log }, (e) => {
    if (e.type === "done") done = e.message;
  });
  if (!done) throw new Error("no answer");
  return done;
}

async function signIn(app: ReturnType<typeof createApp>, email: string): Promise<{ sid: string; id: string }> {
  const res = await request(app).post("/api/auth/signup").send({ email, password: "correct horse battery" }).expect(201);
  const sid = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
  const me = await request(app).get("/api/auth/me").set("Cookie", sid);
  return { sid, id: me.body.user.id as string };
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

describe("documents embedded with another model", () => {
  it("aren't searched; questions say to re-process them; search mixes nothing", async () => {
    const app = createApp(testConfig(), log, { providers: { chat: chatModel, embedding: new OtherModel() } });
    const { id } = await signIn(app, "mixed@example.com");
    const old = await addDoc(id, "finance-old", FINANCE, new BowEmbedding());
    const current = new OtherModel();

    const refused = await askOnce(id, current, "What was Enterprise revenue in 2025?");
    expect(refused.status).toBe("refused");
    expect(refused.content).toMatch(/different embedding model/);

    // A second document on the current model: search returns only its chunks.
    const fresh = await addDoc(id, "finance-new", FINANCE, current);
    const [vector] = await current.embed(["Enterprise revenue 2025"]);
    const hits = await vectorSearch(id, { vector: vector ?? [], documentIds: undefined, limit: 10, embeddingModel: current.model });
    expect(new Set(hits.map((h) => h.documentId))).toEqual(new Set([fresh]));
    const answered = await askOnce(id, current, "What was Enterprise revenue in 2025?");
    expect(answered.status).toBe("complete");
    expect(answered.sources.every((s) => s.documentId === fresh)).toBe(true);
    expect(old).not.toBe(fresh);
  });

  it("re-process re-embeds the stored chunks in the background; then the document is searched", async () => {
    const current = new OtherModel();
    const app = createApp(testConfig(), log, { providers: { chat: chatModel, embedding: current } });
    const owner = await signIn(app, "owner@example.com");
    const docId = await addDoc(owner.id, "finance", FINANCE, new BowEmbedding());
    const chunksBefore = await useTestPool().query<{ n: string }>("SELECT count(*) AS n FROM chunks");

    const list = await request(app).get("/api/docs").set("Cookie", owner.sid).expect(200);
    const doc = (list.body.documents as DocumentSummary[])[0];
    expect(doc).toMatchObject({ needsReembed: true, current: { embeddingModel: "fake-bow", reembedStatus: null } });

    const other = await signIn(app, "other@example.com");
    await request(app).post(`/api/docs/${docId}/reembed`).set("Cookie", other.sid).expect(404);

    const started = await request(app).post(`/api/docs/${docId}/reembed`).set("Cookie", owner.sid).expect(202);
    expect(started.body.document.current.reembedStatus).toBe("running");
    let after: DocumentSummary | undefined;
    for (let i = 0; i < 50; i++) {
      after = (await request(app).get(`/api/docs/${docId}`).set("Cookie", owner.sid)).body.document as DocumentSummary;
      if (after.current?.reembedStatus === null) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(after).toMatchObject({ needsReembed: false, current: { embeddingModel: "other-model", reembedStatus: null, versionNo: 1 } });
    // Nothing re-parsed: same chunks, now all on the new model.
    const rows = await useTestPool().query<{ n: string; models: string[] }>(
      "SELECT count(*) AS n, array_agg(DISTINCT embedding_model) AS models FROM chunks",
    );
    expect(rows.rows[0]).toEqual({ n: chunksBefore.rows[0]?.n, models: ["other-model"] });
    expect((await askOnce(owner.id, current, "What was Enterprise revenue in 2025?")).status).toBe("complete");

    // Already on the current model: nothing to do.
    await request(app).post(`/api/docs/${docId}/reembed`).set("Cookie", owner.sid).expect(409);
  });

  it("a failed re-embed keeps the document out of search and shows the error; a restart marks a running one failed", async () => {
    const failing: EmbeddingProvider = {
      name: "fake",
      model: "other-model",
      dims: 1024,
      embed: () => Promise.reject(new Error("boom")),
    };
    const app = createApp(testConfig(), log, { providers: { chat: chatModel, embedding: failing } });
    const owner = await signIn(app, "owner@example.com");
    const docId = await addDoc(owner.id, "finance", FINANCE, new BowEmbedding());
    await request(app).post(`/api/docs/${docId}/reembed`).set("Cookie", owner.sid).expect(202);
    let doc: DocumentSummary | undefined;
    for (let i = 0; i < 50; i++) {
      doc = (await request(app).get(`/api/docs/${docId}`).set("Cookie", owner.sid)).body.document as DocumentSummary;
      if (doc.current?.reembedStatus === "failed") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(doc).toMatchObject({ needsReembed: true, current: { reembedStatus: "failed", reembedError: "Re-processing failed. Try again." } });

    await useTestPool().query("UPDATE document_versions SET reembed_status = 'running'");
    expect(await failInterruptedReembeds()).toBe(1);
    const { rows } = await useTestPool().query<{ s: string; e: string }>("SELECT reembed_status AS s, reembed_error AS e FROM document_versions");
    expect(rows[0]).toEqual({ s: "failed", e: "Interrupted by a restart. Re-process it again." });
  });
});
