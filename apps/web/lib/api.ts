// The one client module for the API. Same-origin /api paths with cookies; no base URL.
import {
  apiErrorSchema,
  documentListSchema,
  documentResponseSchema,
  meResponseSchema,
  pageListSchema,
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

export async function getDocumentPages(documentId: string): Promise<PageList> {
  return pageListSchema.parse(await (await request(`/docs/${encodeURIComponent(documentId)}/pages`)).json());
}
