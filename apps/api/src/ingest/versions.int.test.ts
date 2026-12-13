import { createHash } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AskEvent } from "@app/shared";
import { ask } from "../answer/ask";
import { REWRITE_SYSTEM } from "../answer/prompt";
import { createApp } from "../app";
import { createChat, listMessages, type ChatRow } from "../data/chats";
import { deleteDocument } from "../data/documents";
import { createUser } from "../data/users";
import { addVersion, createUploadedDocument, getDocumentWithStatus, VersionInProgressError } from "../data/versions";
import { closePool } from "../db/pool";
import { createLogger } from "../logger";
import { ProviderError, type ChatProvider, type EmbeddingProvider } from "../providers/types";
import { testConfig, truncateAll, useTestPool } from "../../test/db";
import { BowEmbedding, fakeRender, FakeVision, promptSources, ScriptedChat } from "../../test/fakes";
import { processVersion } from "./pipeline";

const log = createLogger("silent");
const table = (enterprise2025: string): string =>
  [
    "# Revenue",
    "",
    "| Segment | Revenue 2024 | Revenue 2025 |",
    "| --- | --- | --- |",
    "| Consumer | 4,210 | 4,655 |",
    `| Enterprise | 6,980 | ${enterprise2025} |`,
  ].join("\n");

let userId: string;
let embedding: BowEmbedding;

function upload(text: string): { fileName: string; mimeType: string; bytes: Buffer; sha256: Buffer } {
  const bytes = Buffer.from(text);
  return { fileName: "report.md", mimeType: "text/markdown", bytes, sha256: createHash("sha256").update(bytes).digest() };
}

async function process(versionId: string, emb: EmbeddingProvider = embedding): Promise<void> {
  await useTestPool().query("UPDATE document_versions SET status = 'processing' WHERE id = $1", [versionId]);
  await processVersion(userId, versionId, { vision: new FakeVision(() => ""), embedding: emb, renderPage: fakeRender, log });
}

async function firstVersion(text: string): Promise<{ documentId: string; versionId: string }> {
  const created = await createUploadedDocument(userId, { ...upload(text), title: "report" });
  await process(created.versionId);
  return created;
}

async function rowsFor(versionId: string): Promise<{ versions: number; pages: number; chunks: number }> {
  const q = async (sql: string): Promise<number> =>
    Number((await useTestPool().query<{ n: string }>(sql, [versionId])).rows[0]?.n ?? 0);
  return {
    versions: await q("SELECT count(*) AS n FROM document_versions WHERE id = $1"),
    pages: await q("SELECT count(*) AS n FROM pages WHERE version_id = $1"),
    chunks: await q("SELECT count(*) AS n FROM chunks WHERE version_id = $1"),
  };
}

/** Answers with the Enterprise 2025 figure from whichever source holds the table. */
function chatModel(): ScriptedChat {
  return new ScriptedChat(
    REWRITE_SYSTEM,
    () => "What was Enterprise revenue in 2025?",
    (call) => {
      const [label, text] = [...promptSources(call.messages)].find(([, t]) => t.includes("Enterprise")) ?? [];
      const figure = /\| Enterprise \| [\d,]+ \| ([\d,]+) \|/.exec(text ?? "")?.[1];
      return label && figure ? `Enterprise revenue in 2025 was ${figure} [${label}].` : "Not covered.";
    },
  );
}

async function askOnce(chat: ChatRow, question: string): Promise<Extract<AskEvent, { type: "done" }>["message"]> {
  const events: AskEvent[] = [];
  await ask(userId, chat, question, { chat: chatModel(), embedding, similarityCutoff: 0.2, log }, (e) => events.push(e));
  const last = events.at(-1);
  if (last?.type !== "done") throw new Error(`expected an answer, got ${JSON.stringify(last)}`);
  return last.message;
}

beforeAll(() => {
  useTestPool();
});
afterAll(async () => {
  await closePool();
});
beforeEach(async () => {
  await truncateAll();
  userId = (await createUser("versions@example.com", "x")).id;
  embedding = new BowEmbedding();
});

describe("new versions", () => {
  it("v1 answers until v2 is ready; then only v2 is found, v1's rows are gone, and old answers say what replaced them", async () => {
    const v1 = await firstVersion(table("7,402"));
    const chat = await createChat(userId, "all", []);
    const before = await askOnce(chat, "What was Enterprise revenue in 2025?");
    expect(before.content).toContain("7,402");
    expect(before.sources.find((s) => s.cited)?.versionNo).toBe(1);

    const v2 = await addVersion(userId, v1.documentId, upload(table("8,150")));
    if (!v2) throw new Error("no version");
    expect(v2.versionNo).toBe(2);
    // Queued: v1 is still current and answers.
    const doc = await getDocumentWithStatus(userId, v1.documentId);
    expect(doc?.currentVersionId).toBe(v1.versionId);
    expect(doc?.latest?.versionNo).toBe(2);
    expect(doc?.current?.versionNo).toBe(1);
    expect((await askOnce(chat, "What was Enterprise revenue in 2025?")).content).toContain("7,402");

    await process(v2.versionId);
    expect((await getDocumentWithStatus(userId, v1.documentId))?.currentVersionId).toBe(v2.versionId);
    expect(await rowsFor(v1.versionId)).toEqual({ versions: 0, pages: 0, chunks: 0 });

    const after = await askOnce(chat, "What was Enterprise revenue in 2025?");
    expect(after.content).toContain("8,150");
    expect(after.sources.every((s) => s.versionNo === 2)).toBe(true);

    // The earlier answers keep their text; their v1 sources now name the version that replaced them.
    const old = (await listMessages(userId, chat.id)).filter((m) => m.role === "assistant").slice(0, 2);
    expect(old.map((m) => m.content.includes("7,402"))).toEqual([true, true]);
    expect(old.flatMap((m) => m.sources).every((s) => s.versionNo === 1 && s.replacedBy === 2)).toBe(true);
  });

  it("an answer written while v2 swaps in still says its v1 source was replaced", async () => {
    const v1 = await firstVersion(table("7,402"));
    const v2 = await addVersion(userId, v1.documentId, upload(table("8,150")));
    if (!v2) throw new Error("no version");
    const scripted = chatModel();
    // Sources are retrieved from v1; v2 becomes current before the answer is stored.
    const swapping: ChatProvider = {
      name: "fake",
      model: "fake-chat",
      async *streamAnswer(input) {
        await process(v2.versionId);
        yield* scripted.streamAnswer(input);
      },
      transcribePage: () => Promise.resolve(""),
    };
    const chat = await createChat(userId, "all", []);
    const events: AskEvent[] = [];
    await ask(userId, chat, "What was Enterprise revenue in 2025?", { chat: swapping, embedding, similarityCutoff: 0.2, log }, (e) =>
      events.push(e),
    );
    const last = events.at(-1);
    expect(last?.type).toBe("done");
    const stored = (await listMessages(userId, chat.id)).at(-1);
    expect(stored?.content).toContain("7,402");
    expect(stored?.sources.every((s) => s.versionNo === 1 && s.replacedBy === 2)).toBe(true);
  });

  it("a failed v2 leaves v1 current and searchable, with the error shown; the next upload clears it", async () => {
    const v1 = await firstVersion(table("7,402"));
    const v2 = await addVersion(userId, v1.documentId, upload(table("8,150")));
    if (!v2) throw new Error("no version");
    const failing: EmbeddingProvider = {
      name: "fake",
      model: "fake-bow",
      dims: 1024,
      embed: () => Promise.reject(new ProviderError("upstream", "fake", "OpenAI didn't respond in time.")),
    };
    await process(v2.versionId, failing);

    const doc = await getDocumentWithStatus(userId, v1.documentId);
    expect(doc?.currentVersionId).toBe(v1.versionId);
    expect(doc?.latest).toMatchObject({ versionNo: 2, status: "failed", error: "OpenAI didn't respond in time." });
    expect((await rowsFor(v1.versionId)).chunks).toBeGreaterThan(0);
    const chat = await createChat(userId, "all", []);
    expect((await askOnce(chat, "What was Enterprise revenue in 2025?")).content).toContain("7,402");

    const v3 = await addVersion(userId, v1.documentId, upload(table("8,150")));
    expect(v3?.versionNo).toBe(3);
    expect((await rowsFor(v2.versionId)).versions).toBe(0);
    expect((await rowsFor(v1.versionId)).versions).toBe(1);
  });

  it("a second new version waits until the first finishes", async () => {
    const v1 = await firstVersion(table("7,402"));
    await addVersion(userId, v1.documentId, upload(table("8,150")));
    await expect(addVersion(userId, v1.documentId, upload(table("9,000")))).rejects.toBeInstanceOf(VersionInProgressError);
  });
});

describe("delete while a version is processing", () => {
  it("stops cleanly and leaves no rows, during reading or embedding", async () => {
    for (const phase of ["queued", "embedding"] as const) {
      const v1 = await createUploadedDocument(userId, { ...upload(table("7,402")), title: `report-${phase}` });
      if (phase === "queued") {
        await deleteDocument(userId, v1.documentId);
        await process(v1.versionId);
      } else {
        const deleting: EmbeddingProvider = {
          name: "fake",
          model: "fake-bow",
          dims: 1024,
          embed: async (texts) => {
            await deleteDocument(userId, v1.documentId);
            return embedding.embed(texts);
          },
        };
        await process(v1.versionId, deleting);
      }
      expect(await rowsFor(v1.versionId)).toEqual({ versions: 0, pages: 0, chunks: 0 });
    }
    const { rows } = await useTestPool().query<{ n: string }>(
      "SELECT (SELECT count(*) FROM documents) + (SELECT count(*) FROM pages) + (SELECT count(*) FROM chunks) AS n",
    );
    expect(rows[0]?.n).toBe("0");
  });

  it("a v2 being processed when the document is deleted leaves nothing behind either", async () => {
    const v1 = await firstVersion(table("7,402"));
    const v2 = await addVersion(userId, v1.documentId, upload(table("8,150")));
    if (!v2) throw new Error("no version");
    const deleting: EmbeddingProvider = {
      name: "fake",
      model: "fake-bow",
      dims: 1024,
      embed: async (texts) => {
        await deleteDocument(userId, v1.documentId);
        return embedding.embed(texts);
      },
    };
    await process(v2.versionId, deleting);
    expect(await rowsFor(v1.versionId)).toEqual({ versions: 0, pages: 0, chunks: 0 });
    expect(await rowsFor(v2.versionId)).toEqual({ versions: 0, pages: 0, chunks: 0 });
  });
});

describe("POST /api/docs/:id/versions", () => {
  async function signIn(app: ReturnType<typeof createApp>, email: string): Promise<{ sid: string; id: string }> {
    const res = await request(app).post("/api/auth/signup").send({ email, password: "correct horse battery" }).expect(201);
    const sid = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
    const me = await request(app).get("/api/auth/me").set("Cookie", sid);
    return { sid, id: me.body.user.id as string };
  }

  it("queues a new version for the owner; 409 while one is processing; 404 for another user; 415 for a bad file", async () => {
    let woken = 0;
    const app = createApp(testConfig(), log, { onUploaded: () => (woken += 1), providers: { chat: chatModel(), embedding } });
    const owner = await signIn(app, "owner@example.com");
    userId = owner.id;
    const v1 = await firstVersion(table("7,402"));

    const res = await request(app)
      .post(`/api/docs/${v1.documentId}/versions`)
      .set("Cookie", owner.sid)
      .attach("file", Buffer.from(table("8,150")), "report-v2.md")
      .expect(201);
    expect(res.body.document).toMatchObject({
      currentVersionId: v1.versionId,
      latest: { versionNo: 2, status: "queued", fileName: "report-v2.md" },
      current: { versionNo: 1, status: "ready" },
    });
    expect(woken).toBe(1);

    await request(app)
      .post(`/api/docs/${v1.documentId}/versions`)
      .set("Cookie", owner.sid)
      .attach("file", Buffer.from("x"), "v3.md")
      .expect(409);

    const other = await signIn(app, "other@example.com");
    await request(app)
      .post(`/api/docs/${v1.documentId}/versions`)
      .set("Cookie", other.sid)
      .attach("file", Buffer.from(table("1")), "mine.md")
      .expect(404);
    await request(app)
      .post(`/api/docs/${v1.documentId}/versions`)
      .set("Cookie", owner.sid)
      .attach("file", Buffer.from("\x89PNG\r\n"), "image.pdf")
      .expect(415);
    const { rows } = await useTestPool().query<{ n: string }>("SELECT count(*) AS n FROM document_versions");
    expect(rows[0]?.n).toBe("2");
  });
});
