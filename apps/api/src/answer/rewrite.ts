import { ProviderError, type ChatProvider } from "../providers/types";
import { REWRITE_SYSTEM, rewriteUserMessage, type Turn } from "./prompt";

/**
 * Follow-up rewrite: one ChatProvider call that turns "And in 2024?" into a standalone
 * question, using recent turns. Only called when the chat has earlier turns. A failure
 * is an error for the user, never a silent fallback to the original question alone.
 */
export const REWRITE_MAX_TOKENS = 4000;
export const MAX_REWRITE_CHARS = 500;

export class RewriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RewriteError";
  }
}

/** Validates the model's output: one non-empty line of at most 500 characters. */
export function parseRewrite(output: string): string {
  let text = output.trim().replace(/^(rewritten question|standalone question|question)\s*:\s*/i, "");
  text = text.replace(/^["'“”]+|["'“”]+$/g, "").trim();
  if (text === "" || text.includes("\n") || text.length > MAX_REWRITE_CHARS) {
    throw new RewriteError("Couldn't work out the follow-up question from the conversation. Please ask it in full.");
  }
  return text;
}

export async function rewriteQuestion(chat: ChatProvider, history: Turn[], question: string): Promise<string> {
  let output = "";
  for await (const text of chat.streamAnswer({
    system: REWRITE_SYSTEM,
    messages: [{ role: "user", content: rewriteUserMessage(history, question) }],
    maxTokens: REWRITE_MAX_TOKENS,
  })) {
    output += text;
  }
  if (output.length > MAX_REWRITE_CHARS * 4) {
    throw new ProviderError("upstream", chat.name, "The follow-up rewrite came back malformed.");
  }
  return parseRewrite(output);
}
