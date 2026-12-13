import { createHash, randomBytes } from "node:crypto";
import { createSession, deleteSession, findSessionUser } from "../data/sessions";

export const SESSION_COOKIE = "sid";

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

/** Creates a session and returns the raw token for the cookie. Only its hash is stored. */
export async function startSession(userId: string, ttlDays: number): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  await createSession(userId, hashToken(token), expiresAt);
  return { token, expiresAt };
}

export function resolveSession(token: string): Promise<{ userId: string; email: string } | undefined> {
  return findSessionUser(hashToken(token));
}

export function endSession(userId: string, token: string): Promise<void> {
  return deleteSession(userId, hashToken(token));
}
