import type { AskEvent, Message, Source } from "@app/shared";
import {
  addMessage,
  ChatGoneError,
  chatScopeDocumentIds,
  listMessages,
  type ChatRow,
  type MessageRow,
  type NewMessage,
} from "../data/chats";
import { countSearchableDocuments } from "../data/search";
import type { Logger } from "../logger";
import { ProviderError, providerErrorLog, type ChatProvider, type EmbeddingProvider } from "../providers/types";
import { checkAnswer } from "./citations";
import { ANSWER_SYSTEM, answerMessages, answerUserMessage, type Turn } from "./prompt";
import { retrieve } from "./retrieve";
import { RewriteError, rewriteQuestion } from "./rewrite";

/**
 * One question, end to end (docs/answers-and-citations.md):
 * rewrite (follow-ups) -> search the scope -> gate 1 -> prompt -> stream -> check -> gate 2
 * -> store. Every outcome is stored as a message and sent as an event: an answer, a
 * refusal that says what was searched, or an error. There is no fallback path.
 */
export interface AskDeps {
  chat: ChatProvider;
  embedding: EmbeddingProvider;
  similarityCutoff: number;
  log: Logger;
}

/** Turns of history used for the rewrite and the answer prompt. */
export const HISTORY_TURNS = 3;
export const ANSWER_MAX_TOKENS = 8000;

export function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    status: row.status,
    searchQuery: row.searchQuery,
    sources: row.sources,
    segments: row.segments,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The last few question/answer turns, oldest first. Error messages are skipped. */
export function recentTurns(messages: MessageRow[], turns = HISTORY_TURNS): Turn[] {
  const usable = messages.filter((m) => m.role === "user" || m.status !== "error");
  return usable.slice(-turns * 2).map((m) => ({ role: m.role, content: m.content }));
}

function quoted(text: string): string {
  return `“${text}”`;
}

export async function ask(
  userId: string,
  chat: ChatRow,
  question: string,
  deps: AskDeps,
  emit: (event: AskEvent) => void,
): Promise<void> {
  const log = deps.log.child({ chatId: chat.id });
  const history = recentTurns(await listMessages(userId, chat.id));
  const userRow = await addMessage(userId, chat.id, { role: "user", content: question, status: "complete" });
  emit({ type: "question", message: toMessage(userRow) });

  let searchQuery: string | null = null;
  const finish = async (message: Omit<NewMessage, "role">): Promise<void> => {
    const row = await addMessage(userId, chat.id, { searchQuery, ...message, role: "assistant" });
    emit({ type: message.status === "error" ? "error" : "done", message: toMessage(row) });
  };

  try {
    const documentIds = await chatScopeDocumentIds(userId, chat);
    if (documentIds !== undefined && documentIds.length === 0) {
      await finish({
        status: "refused",
        content:
          "All the documents this chat was limited to have been deleted, so there is nothing left to search. Start a new chat to ask about your other documents.",
      });
      return;
    }
    const counts = await countSearchableDocuments(userId, documentIds, deps.embedding.model);
    if (counts.searchable === 0) {
      await finish({
        status: "refused",
        content:
          counts.ready > 0
            ? "Your documents were processed with a different embedding model than the one the app uses now, so they can't be searched. Re-process them on the Documents page, then ask again."
            : documentIds === undefined
              ? "You don't have any processed documents yet. Upload a document and wait until it's ready, then ask again."
              : "None of the documents this chat is limited to has finished processing yet. Try again when they're ready.",
      });
      return;
    }

    if (history.length > 0) searchQuery = await rewriteQuestion(deps.chat, history, question);
    emit({ type: "search", searchQuery });
    const searched = searchQuery ?? question;
    const queries = searchQuery ? [searchQuery, question] : [question];
    const { hits, bestSimilarity } = await retrieve(userId, queries, documentIds, deps.embedding);
    const scopeText = documentIds === undefined ? "your documents" : "the documents this chat is limited to";

    // Gate 1: nothing close enough. Refuse without calling the model.
    if (hits.length === 0 || bestSimilarity < deps.similarityCutoff) {
      log.info({ best: Math.round(bestSimilarity * 1000) / 1000, hits: hits.length }, "gate 1 refusal");
      await finish({
        status: "refused",
        content: `I couldn't find anything about this in ${scopeText}, so I won't guess. Searched for: ${quoted(searched)}. Try different wording, or upload the document that covers it.`,
      });
      return;
    }

    const sources: Source[] = hits.map((h, i) => ({
      label: `S${i + 1}`,
      chunkId: h.chunkId,
      documentId: h.documentId,
      documentTitle: h.documentTitle,
      versionNo: h.versionNo,
      pageNo: h.pageNo,
      kind: h.kind,
      content: h.content,
      similarity: Math.round(h.similarity * 1000) / 1000,
      cited: false,
    }));
    const messages = answerMessages(history, answerUserMessage(sources, question, searchQuery));
    let answer = "";
    for await (const text of deps.chat.streamAnswer({ system: ANSWER_SYSTEM, messages, maxTokens: ANSWER_MAX_TOKENS })) {
      answer += text;
      emit({ type: "delta", text });
    }

    const check = checkAnswer(answer, new Map(sources.map((s) => [s.label, s.content])));
    const marked = sources.map((s) => ({ ...s, cited: check.citedLabels.has(s.label) }));
    log.info(
      { sources: sources.length, units: check.segments.length, supported: check.supportedCount },
      "answer checked",
    );
    // Gate 2: no supported sentence means no answer.
    if (check.supportedCount === 0) {
      await finish({
        status: "refused",
        content: `Your documents don't clearly answer this, so I won't guess. Searched for: ${quoted(searched)}. The closest passages are listed as sources.`,
        sources: marked,
      });
      return;
    }
    await finish({ status: "complete", content: answer, sources: marked, segments: check.segments });
  } catch (err: unknown) {
    if (err instanceof ChatGoneError) throw err;
    if (err instanceof ProviderError || err instanceof RewriteError) {
      log.warn(
        { code: err instanceof ProviderError ? err.code : "rewrite", ...providerErrorLog(err) },
        "question failed",
      );
      await finish({ status: "error", content: err.message });
      return;
    }
    log.error({ err }, "question failed");
    await finish({ status: "error", content: "Something went wrong while answering. Please try again." });
  }
}
