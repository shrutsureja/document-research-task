import { createHash } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AskEvent } from "@app/shared";
import { createApp } from "../app";
import { ChatGoneError, createChat, deleteChat, getChat, listMessages, type ChatRow } from "../data/chats";
import { deleteDocument } from "../data/documents";
import { createUser } from "../data/users";
import { createUploadedDocument } from "../data/versions";
import { closePool } from "../db/pool";
import { processVersion } from "../ingest/pipeline";
import { createLogger } from "../logger";
import { ProviderError } from "../providers/types";
import { testConfig, truncateAll, useTestPool } from "../../test/db";
import { BowEmbedding, fakeRender, FakeVision, promptSources, ScriptedChat, type ChatCall } from "../../test/fakes";
import { ask, type AskDeps } from "./ask";
import { REWRITE_SYSTEM } from "./prompt";

const log = createLogger("silent");
const FINANCE = [
  "# Revenue",
  "",
  "Revenue by segment",
  "",
  "| Segment | Revenue 2024 | Revenue 2025 |",
  "| --- | --- | --- |",
  "| Consumer | 4,210 | 4,655 |",
  "| Enterprise | 6,980 | 7,402 |",
].join("\n");
const STAFF = "# Staff\n\nThe public sector team had 98 staff in 2024 and 104 staff in 2025.";

let userId: string;
let finance: string;
let staff: string;
let embedding: BowEmbedding;
let chatModel: ScriptedChat;

/** Cites whichever source contains the needle, with a sentence built from it. */
function answerCiting(needle: string, sentence: string): (call: ChatCall) => string {
  return (call) => {
    const label = [...promptSources(call.messages)].find(([, text]) => text.includes(needle))?.[0];
    return label ? `${sentence} [${label}].` : "Your documents don't cover this.";
  };
}

async function addDoc(name: string, text: string): Promise<string> {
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

function deps(): AskDeps {
  return { chat: chatModel, embedding, similarityCutoff: 0.2, log };
}

async function run(chat: ChatRow, question: string): Promise<AskEvent[]> {
  const events: AskEvent[] = [];
  await ask(userId, chat, question, deps(), (e) => events.push(e));
  return events;
}

function final(events: AskEvent[]): Extract<AskEvent, { type: "done" | "error" }>["message"] {
  const last = events.at(-1);
  if (!last || (last.type !== "done" && last.type !== "error")) throw new Error("no final event");
  return last.message;
}

const answerCalls = (): ChatCall[] => chatModel.calls.filter((c) => c.system !== REWRITE_SYSTEM);
const rewriteCalls = (): ChatCall[] => chatModel.calls.filter((c) => c.system === REWRITE_SYSTEM);

beforeAll(() => {
  useTestPool();
});
afterAll(async () => {
  await closePool();
});
beforeEach(async () => {
  await truncateAll();
  userId = (await createUser("asker@example.com", "x")).id;
  embedding = new BowEmbedding();
  finance = await addDoc("finance", FINANCE);
  staff = await addDoc("staff", STAFF);
  embedding.seen.length = 0;
  chatModel = new ScriptedChat(
    REWRITE_SYSTEM,
    () => "What was Enterprise revenue in 2024?",
    answerCiting("7,402", "Enterprise revenue in 2025 was 7,402"),
  );
});

describe("ask", () => {
  it("answers a table question with a checked citation and stores it", async () => {
    const chat = await createChat(userId, "all", []);
    const events = await run(chat, "What was Enterprise revenue in 2025?");
    expect(events.map((e) => e.type)).toEqual(["question", "search", "delta", "delta", "done"]);
    const msg = final(events);
    expect(msg).toMatchObject({ status: "complete", searchQuery: null });
    expect(msg.segments?.[0]).toMatchObject({ supported: true });
    const cited = msg.sources.filter((s) => s.cited);
    expect(cited).toHaveLength(1);
    expect(cited[0]).toMatchObject({ documentId: finance, kind: "table", versionNo: 1, pageNo: 1 });
    expect(rewriteCalls()).toHaveLength(0); // first question: no rewrite call
    expect((await listMessages(userId, chat.id)).map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("refuses an unrelated question at gate 1 without calling the model, saying what was searched", async () => {
    const chat = await createChat(userId, "all", []);
    const msg = final(await run(chat, "Who painted the Mona Lisa?"));
    expect(msg.status).toBe("refused");
    expect(msg.content).toContain("Searched for: “Who painted the Mona Lisa?”");
    expect(chatModel.calls).toHaveLength(0);
  });

  it("refuses at gate 2 when no sentence of the answer is supported", async () => {
    chatModel.answer = () => "Enterprise revenue in 2025 was 9,999 [S1].";
    const chat = await createChat(userId, "all", []);
    const msg = final(await run(chat, "What was Enterprise revenue in 2025?"));
    expect(msg.status).toBe("refused");
    expect(msg.content).toMatch(/don't clearly answer this/);
    expect(msg.sources.length).toBeGreaterThan(0);
    expect(msg.sources.every((s) => !s.cited)).toBe(true);
  });

  it("rewrites a follow-up from recent turns and searches both the rewrite and the original", async () => {
    const chat = await createChat(userId, "all", []);
    await run(chat, "What was Enterprise revenue in 2025?");
    chatModel.answer = answerCiting("6,980", "Enterprise revenue in 2024 was 6,980");
    embedding.seen.length = 0;
    const events = await run(chat, "And in 2024?");

    expect(events.find((e) => e.type === "search")).toEqual({
      type: "search",
      searchQuery: "What was Enterprise revenue in 2024?",
    });
    const rewrite = rewriteCalls()[0];
    expect(rewrite?.messages[0]?.content).toContain("<turn role=\"user\">\nWhat was Enterprise revenue in 2025?");
    expect(rewrite?.messages[0]?.content).toContain("Enterprise revenue in 2025 was 7,402.");
    expect(rewrite?.messages[0]?.content).not.toContain("[S1]");
    expect(embedding.seen).toEqual([["What was Enterprise revenue in 2024?", "And in 2024?"]]);

    const answer = answerCalls().at(-1);
    expect(answer?.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(answer?.messages[1]?.content).not.toMatch(/\[S\d+\]/);
    const msg = final(events);
    expect(msg).toMatchObject({ status: "complete", searchQuery: "What was Enterprise revenue in 2024?" });
  });

  it("a sentence supported only by an earlier answer is flagged, not trusted", async () => {
    const chat = await createChat(userId, "all", []);
    await run(chat, "What was Enterprise revenue in 2025?");
    // Cites a label from the earlier answer that wasn't sent this turn.
    chatModel.answer = () => "As said before, Enterprise revenue in 2025 was 7,402 [S9].";
    const msg = final(await run(chat, "Remind me of that figure?"));
    expect(msg.status).toBe("refused");
  });

  it("a failed or malformed rewrite is an error, with no search and no answer call", async () => {
    const chat = await createChat(userId, "all", []);
    await run(chat, "What was Enterprise revenue in 2025?");
    const before = answerCalls().length;
    embedding.seen.length = 0;

    chatModel.rewrite = () => new ProviderError("upstream", "fake", "Anthropic API error (529).");
    let events = await run(chat, "And in 2024?");
    expect(final(events)).toMatchObject({ status: "error", content: "Anthropic API error (529)." });
    expect(events.map((e) => e.type)).toEqual(["question", "error"]);

    chatModel.rewrite = () => "Line one\nLine two";
    events = await run(chat, "And in 2024?");
    expect(final(events)).toMatchObject({ status: "error", content: expect.stringMatching(/ask it in full/) as unknown });

    expect(embedding.seen).toEqual([]);
    expect(answerCalls()).toHaveLength(before);
  });

  it("a provider error while answering is stored and shown as an error", async () => {
    chatModel.answer = () => new ProviderError("refused", "fake", "The model declined to answer.");
    const chat = await createChat(userId, "all", []);
    expect(final(await run(chat, "What was Enterprise revenue in 2025?"))).toMatchObject({
      status: "error",
      content: "The model declined to answer.",
    });
  });
});

describe("chat scope", () => {
  it("searches only the scoped documents", async () => {
    chatModel.answer = answerCiting("98 staff", "The public sector team had 98 staff in 2024");
    const chat = await createChat(userId, "selected", [staff]);
    const msg = final(await run(chat, "How many staff did the public sector team have in 2024, and what was revenue?"));
    expect(msg.status).toBe("complete");
    expect(msg.sources.length).toBeGreaterThan(0);
    expect(msg.sources.every((s) => s.documentId === staff)).toBe(true);
  });

  it("after a scoped document is deleted, the thread stays and new questions search the rest; none left says so", async () => {
    const chat = await createChat(userId, "selected", [finance, staff]);
    expect(final(await run(chat, "What was Enterprise revenue in 2025?")).status).toBe("complete");

    expect(await deleteDocument(userId, finance)).toBe(true);
    const after = await getChat(userId, chat.id);
    if (!after) throw new Error("chat gone");
    expect(after.documents.map((d) => d.id)).toEqual([staff]);
    expect(await listMessages(userId, chat.id)).toHaveLength(2);

    chatModel.answer = answerCiting("98 staff", "The public sector team had 98 staff in 2024");
    const msg = final(await run(after, "How many public sector staff were there in 2024?"));
    expect(msg.sources.every((s) => s.documentId === staff)).toBe(true);

    expect(await deleteDocument(userId, staff)).toBe(true);
    embedding.seen.length = 0;
    const calls = chatModel.calls.length;
    const none = final(await run(after, "And in 2025?"));
    expect(none).toMatchObject({ status: "refused" });
    expect(none.content).toMatch(/limited to have been deleted/);
    expect(embedding.seen).toEqual([]);
    expect(chatModel.calls).toHaveLength(calls);
  });
});

describe("chats API", () => {
  const fakeProviders = (): { chat: ScriptedChat; embedding: BowEmbedding } => ({ chat: chatModel, embedding });

  async function signIn(app: ReturnType<typeof createApp>, email: string): Promise<string> {
    const res = await request(app).post("/api/auth/signup").send({ email, password: "correct horse battery" }).expect(201);
    return (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
  }

  it("streams one question as server-sent events and the thread shows it after", async () => {
    const app = createApp(testConfig({ SIMILARITY_CUTOFF: "0.2" }), log, { providers: fakeProviders() });
    const sid = await signIn(app, "sse@example.com");
    const me = await request(app).get("/api/auth/me").set("Cookie", sid);
    userId = me.body.user.id as string;
    await addDoc("finance", FINANCE);

    const created = await request(app).post("/api/chats").set("Cookie", sid).send({ scope: "all" }).expect(201);
    const chatId = created.body.chat.id as string;
    const res = await request(app)
      .post(`/api/chats/${chatId}/messages`)
      .set("Cookie", sid)
      .send({ question: "What was Enterprise revenue in 2025?" })
      .buffer(true)
      .parse((r, cb) => {
        let data = "";
        r.on("data", (c: Buffer) => (data += c.toString()));
        r.on("end", () => cb(null, data));
      })
      .expect(200);
    expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
    const events = (res.body as string)
      .split("\n\n")
      .filter((b) => b.startsWith("data: "))
      .map((b) => JSON.parse(b.slice(6)) as AskEvent);
    expect(events.map((e) => e.type)).toEqual(["question", "search", "delta", "delta", "done"]);

    const thread = await request(app).get(`/api/chats/${chatId}`).set("Cookie", sid).expect(200);
    expect(thread.body.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
    expect(thread.body.chat.title).toBe("What was Enterprise revenue in 2025?");
    await request(app).post(`/api/chats/${chatId}/messages`).set("Cookie", sid).send({ question: " " }).expect(400);
  });

  it("another user's document in a scope, or another user's chat, is a 404", async () => {
    const app = createApp(testConfig(), log, { providers: fakeProviders() });
    const b = await signIn(app, "b@example.com");
    // finance belongs to the user created in beforeEach.
    await request(app).post("/api/chats").set("Cookie", b).send({ scope: "selected", documentIds: [finance] }).expect(404);
    const { rows } = await useTestPool().query<{ n: string }>("SELECT count(*) AS n FROM chats");
    expect(rows[0]?.n).toBe("0");

    const owned = await createChat(userId, "all", []);
    await request(app).get(`/api/chats/${owned.id}`).set("Cookie", b).expect(404);
    await request(app).post(`/api/chats/${owned.id}/messages`).set("Cookie", b).send({ question: "hi" }).expect(404);
    const list = await request(app).get("/api/chats").set("Cookie", b).expect(200);
    expect(list.body.chats).toEqual([]);
    await request(app).post("/api/chats").set("Cookie", b).send({ scope: "selected", documentIds: [] }).expect(400);
  });
});

describe("delete means gone", () => {
  async function countFor(documentId: string): Promise<Record<string, number>> {
    const q = async (sql: string): Promise<number> =>
      Number((await useTestPool().query<{ n: string }>(sql, [documentId])).rows[0]?.n ?? 0);
    return {
      documents: await q("SELECT count(*) AS n FROM documents WHERE id = $1"),
      versions: await q("SELECT count(*) AS n FROM document_versions WHERE document_id = $1"),
      pages: await q(
        "SELECT count(*) AS n FROM pages p JOIN document_versions v ON v.id = p.version_id WHERE v.document_id = $1",
      ),
      chunks: await q(
        "SELECT count(*) AS n FROM chunks c JOIN document_versions v ON v.id = c.version_id WHERE v.document_id = $1",
      ),
      scopes: await q("SELECT count(*) AS n FROM chat_documents WHERE document_id = $1"),
      snippets: await q(
        `SELECT count(*) AS n FROM messages m, jsonb_array_elements(m.citations) e
          WHERE e->>'documentId' = $1 AND (e->>'content' <> '' OR e->>'documentTitle' <> '')`,
      ),
    };
  }

  it("removes versions, file bytes, pages, chunks and scopes, and scrubs quoted snippets; other documents stay", async () => {
    const chat = await createChat(userId, "selected", [finance, staff]);
    expect(final(await run(chat, "What was Enterprise revenue in 2025?")).status).toBe("complete");
    const before = await countFor(finance);
    expect(before.chunks).toBeGreaterThan(0);
    expect(before.snippets).toBeGreaterThan(0);

    const app = createApp(testConfig(), log, { providers: { chat: chatModel, embedding } });
    const res = await request(app).post("/api/auth/signup").send({ email: "deleter@example.com", password: "correct horse battery" });
    const sid = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
    // Someone else's document: 404, and nothing changes.
    await request(app).delete(`/api/docs/${finance}`).set("Cookie", sid).expect(404);
    expect(await countFor(finance)).toEqual(before);

    expect(await deleteDocument(userId, finance)).toBe(true);
    expect(await countFor(finance)).toEqual({ documents: 0, versions: 0, pages: 0, chunks: 0, scopes: 0, snippets: 0 });
    expect(await deleteDocument(userId, finance)).toBe(false);

    // The thread stays, with the source shown as deleted; the other document is untouched.
    const [, answer] = await listMessages(userId, chat.id);
    expect(answer?.content).toContain("7,402");
    const gone = answer?.sources.filter((s) => s.documentId === finance) ?? [];
    expect(gone.length).toBeGreaterThan(0);
    expect(gone.every((s) => s.deleted === true && s.content === "" && s.documentTitle === "")).toBe(true);
    expect((await countFor(staff)).chunks).toBeGreaterThan(0);
  });

  it("an answer stored after its source's document was deleted stores no snippet", async () => {
    const chat = await createChat(userId, "all", []);
    chatModel.answer = (call) => {
      // The document disappears while the answer is being written.
      void deleteDocument(userId, finance);
      return answerCiting("7,402", "Enterprise revenue in 2025 was 7,402")(call);
    };
    await run(chat, "What was Enterprise revenue in 2025?");
    expect((await countFor(finance)).snippets).toBe(0);
  });

  it("DELETE /api/docs/:id answers 204 for the owner and 404 after", async () => {
    const app = createApp(testConfig(), log, { providers: { chat: chatModel, embedding } });
    const res = await request(app).post("/api/auth/signup").send({ email: "owner@example.com", password: "correct horse battery" });
    const sid = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
    const me = await request(app).get("/api/auth/me").set("Cookie", sid);
    userId = me.body.user.id as string;
    const doc = await addDoc("mine", FINANCE);
    await request(app).delete(`/api/docs/${doc}`).set("Cookie", sid).expect(204);
    await request(app).get(`/api/docs/${doc}`).set("Cookie", sid).expect(404);
    await request(app).delete(`/api/docs/${doc}`).set("Cookie", sid).expect(404);
    await request(app).delete("/api/docs/not-a-uuid").set("Cookie", sid).expect(404);
  });
});

describe("delete a chat", () => {
  it("removes the chat, its messages and scope rows; another user gets 404; the documents stay", async () => {
    const chat = await createChat(userId, "selected", [finance, staff]);
    await run(chat, "What was Enterprise revenue in 2025?");
    const app = createApp(testConfig(), log, { providers: { chat: chatModel, embedding } });
    const signUp = async (email: string): Promise<string> => {
      const res = await request(app).post("/api/auth/signup").send({ email, password: "correct horse battery" });
      return (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
    };
    const other = await signUp("other-chat@example.com");
    await request(app).delete(`/api/chats/${chat.id}`).set("Cookie", other).expect(404);
    expect(await listMessages(userId, chat.id)).toHaveLength(2);

    expect(await deleteChat(userId, chat.id)).toBe(true);
    const count = async (sql: string): Promise<string | undefined> =>
      (await useTestPool().query<{ n: string }>(sql, [chat.id])).rows[0]?.n;
    expect(await count("SELECT count(*) AS n FROM chats WHERE id = $1")).toBe("0");
    expect(await count("SELECT count(*) AS n FROM messages WHERE chat_id = $1")).toBe("0");
    expect(await count("SELECT count(*) AS n FROM chat_documents WHERE chat_id = $1")).toBe("0");
    expect(await deleteChat(userId, chat.id)).toBe(false);
    const { rows } = await useTestPool().query<{ n: string }>("SELECT count(*) AS n FROM documents WHERE user_id = $1", [userId]);
    expect(rows[0]?.n).toBe("2");
  });

  it("a chat deleted while an answer is being written stops quietly and stores nothing", async () => {
    const chat = await createChat(userId, "all", []);
    chatModel.answer = (call) => {
      void deleteChat(userId, chat.id);
      return answerCiting("7,402", "Enterprise revenue in 2025 was 7,402")(call);
    };
    await expect(run(chat, "What was Enterprise revenue in 2025?")).rejects.toBeInstanceOf(ChatGoneError);
    const { rows } = await useTestPool().query<{ n: string }>("SELECT count(*) AS n FROM messages WHERE chat_id = $1", [chat.id]);
    expect(rows[0]?.n).toBe("0");
  });

  it("DELETE /api/chats/:id answers 204 for the owner, then 404", async () => {
    const app = createApp(testConfig(), log, { providers: { chat: chatModel, embedding } });
    const res = await request(app).post("/api/auth/signup").send({ email: "chat-owner@example.com", password: "correct horse battery" });
    const sid = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("sid="))?.split(";")[0] ?? "";
    const created = await request(app).post("/api/chats").set("Cookie", sid).send({ scope: "all" }).expect(201);
    const id = created.body.chat.id as string;
    await request(app).delete(`/api/chats/${id}`).set("Cookie", sid).expect(204);
    await request(app).get(`/api/chats/${id}`).set("Cookie", sid).expect(404);
    await request(app).delete(`/api/chats/${id}`).set("Cookie", sid).expect(404);
    expect((await request(app).get("/api/chats").set("Cookie", sid)).body.chats).toEqual([]);
  });
});
