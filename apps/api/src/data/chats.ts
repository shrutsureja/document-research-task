import type { ChatScope, Segment, Source } from "@app/shared";
import { getPool, withTransaction } from "../db/pool";

/**
 * Chats, their scope and their messages. userId first, filtered on every query.
 */
export interface ChatRow {
  id: string;
  title: string;
  scope: ChatScope;
  documents: Array<{ id: string; title: string }>;
  createdAt: Date;
  updatedAt: Date;
}

export interface MessageRow {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "complete" | "refused" | "error";
  searchQuery: string | null;
  sources: Source[];
  segments: Segment[] | null;
  createdAt: Date;
}

/** Thrown when a scope names a document the user doesn't have (the route answers 404). */
export class UnknownDocumentError extends Error {
  constructor() {
    super("document not found");
    this.name = "UnknownDocumentError";
  }
}

const CHAT_SELECT = `
  SELECT c.id, c.title, c.scope, c.created_at AS "createdAt", c.updated_at AS "updatedAt",
         COALESCE((SELECT json_agg(json_build_object('id', d.id, 'title', d.title) ORDER BY d.title)
                     FROM chat_documents cd JOIN documents d ON d.id = cd.document_id AND d.user_id = cd.user_id
                    WHERE cd.chat_id = c.id AND cd.user_id = c.user_id), '[]'::json) AS documents
    FROM chats c`;

export async function createChat(userId: string, scope: ChatScope, documentIds: string[]): Promise<ChatRow> {
  const ids = scope === "selected" ? [...new Set(documentIds)] : [];
  const chatId = await withTransaction(async (client) => {
    if (ids.length > 0) {
      const owned = await client.query<{ id: string }>(
        "SELECT id FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[])",
        [userId, ids],
      );
      if (owned.rowCount !== ids.length) throw new UnknownDocumentError();
    }
    const chat = await client.query<{ id: string }>(
      "INSERT INTO chats (user_id, scope) VALUES ($1, $2) RETURNING id",
      [userId, scope],
    );
    const id = chat.rows[0]?.id;
    if (!id) throw new Error("insert returned no row");
    if (ids.length > 0) {
      await client.query(
        "INSERT INTO chat_documents (chat_id, document_id, user_id) SELECT $2, unnest($3::uuid[]), $1",
        [userId, id, ids],
      );
    }
    return id;
  });
  const row = await getChat(userId, chatId);
  if (!row) throw new Error("created chat not found");
  return row;
}

export async function listChats(userId: string): Promise<ChatRow[]> {
  const { rows } = await getPool().query<ChatRow>(`${CHAT_SELECT} WHERE c.user_id = $1 ORDER BY c.updated_at DESC`, [
    userId,
  ]);
  return rows;
}

export async function getChat(userId: string, chatId: string): Promise<ChatRow | undefined> {
  const { rows } = await getPool().query<ChatRow>(`${CHAT_SELECT} WHERE c.user_id = $1 AND c.id = $2`, [
    userId,
    chatId,
  ]);
  return rows[0];
}

/**
 * The document ids a question in this chat may search: undefined means all of the user's
 * documents; an empty array means the chat was limited to documents that are all deleted.
 */
export async function chatScopeDocumentIds(userId: string, chat: ChatRow): Promise<string[] | undefined> {
  if (chat.scope === "all") return undefined;
  const { rows } = await getPool().query<{ id: string }>(
    "SELECT document_id AS id FROM chat_documents WHERE user_id = $1 AND chat_id = $2",
    [userId, chat.id],
  );
  return rows.map((r) => r.id);
}

const MESSAGE_COLUMNS = `id, role, content, status, search_query AS "searchQuery", citations AS sources,
  checked AS segments, created_at AS "createdAt"`;

export async function listMessages(userId: string, chatId: string): Promise<MessageRow[]> {
  const { rows } = await getPool().query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE user_id = $1 AND chat_id = $2 ORDER BY created_at, role DESC`,
    [userId, chatId],
  );
  return rows;
}

export interface NewMessage {
  role: "user" | "assistant";
  content: string;
  status: "complete" | "refused" | "error";
  searchQuery?: string | null;
  sources?: Source[];
  segments?: Segment[] | null;
}

/** The chat was deleted (by its owner) while a question in it was being answered. */
export class ChatGoneError extends Error {
  constructor() {
    super("chat deleted");
    this.name = "ChatGoneError";
  }
}

/** Deletes a chat; its messages and scope rows go by cascade. False when it isn't the user's. */
export async function deleteChat(userId: string, chatId: string): Promise<boolean> {
  const { rowCount } = await getPool().query("DELETE FROM chats WHERE user_id = $1 AND id = $2", [userId, chatId]);
  return (rowCount ?? 0) > 0;
}

export async function addMessage(userId: string, chatId: string, message: NewMessage): Promise<MessageRow> {
  return withTransaction(async (client) => {
    // The documents may have changed while this answer was being written. A source whose
    // document was deleted is stored scrubbed; one whose version was replaced is stored
    // with replacedBy. The lock makes this wait for deleteDocument and completeVersion
    // (which lock the document row), and them wait for this.
    const sourceDocs = [...new Set((message.sources ?? []).map((s) => s.documentId))];
    const { rows: alive } = await client.query<{ id: string; currentNo: number | null }>(
      `SELECT d.id, v.version_no AS "currentNo"
         FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id AND v.user_id = d.user_id
        WHERE d.user_id = $1 AND d.id = ANY($2::uuid[])
          FOR KEY SHARE OF d`,
      [userId, sourceDocs],
    );
    const current = new Map(alive.map((r) => [r.id, r.currentNo]));
    const sources = (message.sources ?? []).map((s) => {
      if (!current.has(s.documentId)) return { ...s, content: "", documentTitle: "", deleted: true };
      const now = current.get(s.documentId);
      return now !== null && now !== undefined && now !== s.versionNo ? { ...s, replacedBy: now } : s;
    });
    const { rows } = await client.query<MessageRow>(
      `INSERT INTO messages (chat_id, user_id, role, content, status, search_query, citations, checked)
       VALUES ($2, $1, $3, $4, $5, $6, $7, $8) RETURNING ${MESSAGE_COLUMNS}`,
      [
        userId,
        chatId,
        message.role,
        message.content,
        message.status,
        message.searchQuery ?? null,
        JSON.stringify(sources),
        message.segments ? JSON.stringify(message.segments) : null,
      ],
    );
    // The first question names the chat; every message moves it to the top of the list.
    await client.query(
      `UPDATE chats SET updated_at = now(),
              title = CASE WHEN title = '' AND $3 = 'user' THEN left($4, 80) ELSE title END
        WHERE user_id = $1 AND id = $2`,
      [userId, chatId, message.role, message.content],
    );
    const row = rows[0];
    if (!row) throw new Error("insert returned no row");
    return row;
  }).catch((err: unknown) => {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "23503") throw new ChatGoneError();
    throw err;
  });
}
