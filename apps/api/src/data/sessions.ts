import { getPool } from "../db/pool";

export async function createSession(userId: string, tokenHash: Buffer, expiresAt: Date): Promise<void> {
  await getPool().query("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)", [
    userId,
    tokenHash,
    expiresAt,
  ]);
}

/**
 * Resolves a session token to its user. Like the user lookups, this establishes userId,
 * so it can't take one. Expired sessions never match.
 */
export async function findSessionUser(tokenHash: Buffer): Promise<{ userId: string; email: string } | undefined> {
  const { rows } = await getPool().query<{ userId: string; email: string }>(
    `SELECT s.user_id AS "userId", u.email
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash],
  );
  return rows[0];
}

export async function deleteSession(userId: string, tokenHash: Buffer): Promise<void> {
  await getPool().query("DELETE FROM sessions WHERE user_id = $1 AND token_hash = $2", [userId, tokenHash]);
}

export async function deleteExpiredSessions(): Promise<number> {
  const { rowCount } = await getPool().query("DELETE FROM sessions WHERE expires_at <= now()");
  return rowCount ?? 0;
}
