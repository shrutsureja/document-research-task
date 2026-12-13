import { Router } from "express";
import { z } from "zod";
import { askSchema, createChatSchema, type AskEvent, type ChatSummary } from "@app/shared";
import { ask, toMessage, type AskDeps } from "../answer/ask";
import { currentUser, requireUser } from "../auth/middleware";
import { ChatGoneError, createChat, deleteChat, getChat, listChats, listMessages, UnknownDocumentError, type ChatRow } from "../data/chats";
import { notFound } from "../http/errors";

/**
 * Chats: create with a scope, list, read, and ask (server-sent events). Thin: validate,
 * call data/ or answer/, respond. Another user's chat or document id is a plain 404.
 */
const idParam = z.object({ id: z.uuid() });

function toSummary(c: ChatRow): ChatSummary {
  return {
    id: c.id,
    title: c.title,
    scope: c.scope,
    documents: c.documents,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export function chatsRouter(deps: AskDeps): Router {
  const router = Router();
  router.use(requireUser);

  router.get("/", async (_req, res) => {
    const user = currentUser(res);
    res.json({ chats: (await listChats(user.id)).map(toSummary) });
  });

  router.post("/", async (req, res) => {
    const user = currentUser(res);
    const body = createChatSchema.parse(req.body);
    try {
      const chat = await createChat(user.id, body.scope, body.documentIds);
      res.status(201).json({ chat: toSummary(chat) });
    } catch (err: unknown) {
      if (err instanceof UnknownDocumentError) throw notFound("Document not found");
      throw err;
    }
  });

  router.get("/:id", async (req, res) => {
    const user = currentUser(res);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw notFound();
    const chat = await getChat(user.id, parsed.data.id);
    if (!chat) throw notFound();
    const messages = await listMessages(user.id, chat.id);
    res.json({ chat: toSummary(chat), messages: messages.map(toMessage) });
  });

  /** Asks a question. The reply is a stream of server-sent events (see AskEvent). */
  router.post("/:id/messages", async (req, res) => {
    const user = currentUser(res);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw notFound();
    const { question } = askSchema.parse(req.body);
    const chat = await getChat(user.id, parsed.data.id);
    if (!chat) throw notFound();

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    const send = (event: AskEvent): void => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    // The answer is generated and stored even if the browser goes away, so the thread
    // shows it on reload.
    try {
      await ask(user.id, chat, question, deps, send);
    } catch (err: unknown) {
      // Deleted mid-answer by its owner: nothing to store or show.
      if (!(err instanceof ChatGoneError)) throw err;
    } finally {
      res.end();
    }
  });

  /** Deletes a chat with all its messages. */
  router.delete("/:id", async (req, res) => {
    const user = currentUser(res);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw notFound();
    if (!(await deleteChat(user.id, parsed.data.id))) throw notFound();
    res.status(204).end();
  });

  return router;
}
