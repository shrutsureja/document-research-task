// The one client module for the API. Same-origin /api paths with cookies; no base URL.
import {
  askEventSchema,
  chatDetailSchema,
  chatListSchema,
  chatResponseSchema,
  type AskEvent,
  type ChatDetail,
  type ChatSummary,
  type CreateChat,
  apiErrorSchema,
  documentListSchema,
  documentResponseSchema,
  meResponseSchema,
  pageListSchema,
  pageViewSchema,
  type PageView,
  type Credentials,
  type DocumentSummary,
  type PageList,
  type PublicUser,
} from "@app/shared";

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      credentials: "same-origin",
      // A FormData body sets its own multipart Content-Type (with the boundary).
      headers: init.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...init.headers },
    });
  } catch {
    throw new ApiRequestError(0, "network", "Can't reach the server. Check your connection and try again.");
  }
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    const parsed = apiErrorSchema.safeParse(body);
    throw parsed.success
      ? new ApiRequestError(res.status, parsed.data.error.code, parsed.data.error.message)
      : new ApiRequestError(res.status, "http_error", `Request failed (${res.status}).`);
  }
  return res;
}

async function userFrom(res: Response): Promise<PublicUser> {
  return meResponseSchema.parse(await res.json()).user;
}

export async function signUp(creds: Credentials): Promise<PublicUser> {
  return userFrom(await request("/auth/signup", { method: "POST", body: JSON.stringify(creds) }));
}

export async function logIn(creds: Credentials): Promise<PublicUser> {
  return userFrom(await request("/auth/login", { method: "POST", body: JSON.stringify(creds) }));
}

export async function logOut(): Promise<void> {
  await request("/auth/logout", { method: "POST" });
}

/** The signed-in user, or null when not signed in. */
export async function getMe(): Promise<PublicUser | null> {
  try {
    return await userFrom(await request("/auth/me"));
  } catch (err: unknown) {
    if (err instanceof ApiRequestError && err.status === 401) return null;
    throw err;
  }
}

export async function listDocuments(): Promise<DocumentSummary[]> {
  return documentListSchema.parse(await (await request("/docs")).json()).documents;
}

/** Uploads one file; the server checks its type and size and queues it for processing. */
export async function uploadDocument(file: File): Promise<DocumentSummary> {
  const body = new FormData();
  body.append("file", file);
  return documentResponseSchema.parse(await (await request("/docs", { method: "POST", body })).json()).document;
}

/** Uploads a new version of a document; the current version stays in use until it's ready. */
export async function uploadVersion(documentId: string, file: File): Promise<DocumentSummary> {
  const body = new FormData();
  body.append("file", file);
  return documentResponseSchema.parse(
    await (await request(`/docs/${encodeURIComponent(documentId)}/versions`, { method: "POST", body })).json(),
  ).document;
}

export async function getDocumentPages(documentId: string): Promise<PageList> {
  return pageListSchema.parse(await (await request(`/docs/${encodeURIComponent(documentId)}/pages`)).json());
}

function pagePath(documentId: string, versionNo: number, pageNo: number): string {
  return `/docs/${encodeURIComponent(documentId)}/versions/${versionNo}/pages/${pageNo}`;
}

/** One page of a ready version, for the page viewer. */
export async function getPageView(documentId: string, versionNo: number, pageNo: number): Promise<PageView> {
  return pageViewSchema.parse(await (await request(pagePath(documentId, versionNo, pageNo))).json());
}

/** Same-origin URL of a PDF page rendered as an image, for an <img>. */
export function pageImageUrl(documentId: string, versionNo: number, pageNo: number): string {
  return `/api${pagePath(documentId, versionNo, pageNo)}/image`;
}

/** Re-embeds a document with the app's current embedding model, in the background. */
export async function reembedDocument(documentId: string): Promise<DocumentSummary> {
  return documentResponseSchema.parse(
    await (await request(`/docs/${encodeURIComponent(documentId)}/reembed`, { method: "POST" })).json(),
  ).document;
}

/** Deletes a document and everything derived from it. */
export async function deleteDocument(documentId: string): Promise<void> {
  await request(`/docs/${encodeURIComponent(documentId)}`, { method: "DELETE" });
}

/** Deletes a chat and all its messages. */
export async function deleteChat(chatId: string): Promise<void> {
  await request(`/chats/${encodeURIComponent(chatId)}`, { method: "DELETE" });
}

export async function listChats(): Promise<ChatSummary[]> {
  return chatListSchema.parse(await (await request("/chats")).json()).chats;
}

export async function createChat(input: CreateChat): Promise<ChatSummary> {
  return chatResponseSchema.parse(await (await request("/chats", { method: "POST", body: JSON.stringify(input) })).json())
    .chat;
}

export async function getChat(chatId: string): Promise<ChatDetail> {
  return chatDetailSchema.parse(await (await request(`/chats/${encodeURIComponent(chatId)}`)).json());
}

/**
 * Asks a question and reads the server-sent events as they arrive (fetch, because
 * EventSource can't POST). Each event is validated before it reaches the page.
 */
export async function askQuestion(chatId: string, question: string, onEvent: (event: AskEvent) => void): Promise<void> {
  const res = await request(`/chats/${encodeURIComponent(chatId)}/messages`, {
    method: "POST",
    body: JSON.stringify({ question }),
    headers: { Accept: "text/event-stream" },
  });
  const reader = res.body?.getReader();
  if (!reader) throw new ApiRequestError(0, "stream", "The answer couldn't be streamed.");
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut = buffer.indexOf("\n\n");
    while (cut >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("\n");
      if (data !== "") onEvent(askEventSchema.parse(JSON.parse(data)));
      cut = buffer.indexOf("\n\n");
    }
  }
}
