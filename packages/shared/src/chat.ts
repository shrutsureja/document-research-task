import { z } from "zod";

/** A chat covers all the user's documents, or a selected set. */
export const chatScopeSchema = z.enum(["all", "selected"]);
export type ChatScope = z.infer<typeof chatScopeSchema>;

export const createChatSchema = z
  .object({
    scope: chatScopeSchema,
    documentIds: z.array(z.uuid()).max(100).default([]),
  })
  .refine((v) => v.scope === "all" || v.documentIds.length > 0, {
    message: "Choose at least one document, or ask across all documents.",
    path: ["documentIds"],
  });
export type CreateChat = z.input<typeof createChatSchema>;

export const askSchema = z.object({
  question: z.string().trim().min(1, "Type a question.").max(2000, "Questions can be at most 2,000 characters."),
});
export type Ask = z.infer<typeof askSchema>;

/** One source sent to the model for one answer, as the user sees it in the sources panel. */
export const sourceSchema = z.object({
  label: z.string(),
  chunkId: z.uuid(),
  documentId: z.uuid(),
  documentTitle: z.string(),
  versionNo: z.number().int(),
  pageNo: z.number().int(),
  kind: z.enum(["text", "table"]),
  /** The chunk text. Scrubbed (set to "") when its document is deleted. */
  content: z.string(),
  similarity: z.number(),
  /** True when at least one supported sentence cites it. */
  cited: z.boolean(),
  /** Set when the document was deleted after the answer. */
  deleted: z.boolean().optional(),
  /** Set when a newer version replaced the cited one: that version's number. */
  replacedBy: z.number().int().optional(),
});
export type Source = z.infer<typeof sourceSchema>;

/** One unit of a checked answer: a sentence, list item or table row, or a heading. */
export const segmentSchema = z.object({
  /** Markdown of this unit. */
  text: z.string(),
  block: z.enum(["paragraph", "list", "table", "heading"]),
  /** Index of the block (paragraph, list or table) it belongs to, for rendering. */
  blockIndex: z.number().int(),
  /** Null for headings and table headers, which aren't checked. */
  supported: z.boolean().nullable(),
  labels: z.array(z.string()),
  reasons: z.array(z.string()),
});
export type Segment = z.infer<typeof segmentSchema>;

export const messageSchema = z.object({
  id: z.uuid(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  status: z.enum(["complete", "refused", "error"]),
  /** For a follow-up: the standalone question that was searched. */
  searchQuery: z.string().nullable(),
  sources: z.array(sourceSchema),
  segments: z.array(segmentSchema).nullable(),
  createdAt: z.string(),
});
export type Message = z.infer<typeof messageSchema>;

export const chatSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  scope: chatScopeSchema,
  /** The scoped documents that still exist; empty for scope "all". */
  documents: z.array(z.object({ id: z.uuid(), title: z.string() })),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ChatSummary = z.infer<typeof chatSummarySchema>;

export const chatListSchema = z.object({ chats: z.array(chatSummarySchema) });
export const chatResponseSchema = z.object({ chat: chatSummarySchema });
export const chatDetailSchema = z.object({ chat: chatSummarySchema, messages: z.array(messageSchema) });
export type ChatDetail = z.infer<typeof chatDetailSchema>;

/**
 * Server-sent events for one question (POST /api/chats/:id/messages):
 * - question: the stored user message
 * - search: what is searched (searchQuery is the rewrite for a follow-up)
 * - delta: streamed answer text, before checking
 * - done: the stored assistant message, checked (or the refusal)
 * - error: the stored error message
 */
export const askEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("question"), message: messageSchema }),
  z.object({ type: z.literal("search"), searchQuery: z.string().nullable() }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("done"), message: messageSchema }),
  z.object({ type: z.literal("error"), message: messageSchema }),
]);
export type AskEvent = z.infer<typeof askEventSchema>;
