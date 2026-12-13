import pg from "pg";

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

let pool: pg.Pool | undefined;

/** Creates the process-wide pool. Only the server entry point and tests call this. */
export function initPool(databaseUrl: string): pg.Pool {
  if (pool) return pool;
  pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  return pool;
}

/** The pool. Only code in data/ and db/ may call this. */
export function getPool(): pg.Pool {
  if (!pool) throw new Error("Database pool not initialised");
  return pool;
}

export async function closePool(): Promise<void> {
  const p = pool;
  pool = undefined;
  if (p) await p.end();
}

/** Runs fn in one transaction: commit on success, rollback on any error. */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err: unknown) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
