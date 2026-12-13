import { getPool } from "../db/pool";

/**
 * Users. These two lookups are the only data functions that don't take userId first,
 * because they are how a userId is established (sign-up and login).
 */
export interface UserRow {
  id: string;
  email: string;
  passwordHash: string;
}

export class EmailTakenError extends Error {
  constructor() {
    super("email already registered");
    this.name = "EmailTakenError";
  }
}

export async function createUser(email: string, passwordHash: string): Promise<{ id: string; email: string }> {
  try {
    const { rows } = await getPool().query<{ id: string; email: string }>(
      "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email",
      [email, passwordHash],
    );
    const row = rows[0];
    if (!row) throw new Error("insert returned no row");
    return row;
  } catch (err: unknown) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") throw new EmailTakenError();
    throw err;
  }
}

export async function findUserByEmail(email: string): Promise<UserRow | undefined> {
  const { rows } = await getPool().query<UserRow>(
    'SELECT id, email, password_hash AS "passwordHash" FROM users WHERE email = $1',
    [email],
  );
  return rows[0];
}

export async function getUser(userId: string): Promise<{ id: string; email: string } | undefined> {
  const { rows } = await getPool().query<{ id: string; email: string }>("SELECT id, email FROM users WHERE id = $1", [
    userId,
  ]);
  return rows[0];
}
