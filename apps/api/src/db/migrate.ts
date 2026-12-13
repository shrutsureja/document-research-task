import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../logger";
import { getPool } from "./pool";

const FILE_RE = /^\d{3}_[a-z0-9_]+\.sql$/;
/** Arbitrary constant: serialises migration runs if two processes start at once. */
const LOCK_ID = 727_401;

/**
 * Applies every migrations/NNN_name.sql not yet recorded in schema_migrations, in order,
 * each in its own transaction. Committed migrations are never edited; add a new file.
 */
export async function migrate(dir: string, log: Logger): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => FILE_RE.test(f)).sort();
  const client = await getPool().connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const done = new Set(
      (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name),
    );
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(join(dir, file), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (err: unknown) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`, {
          cause: err,
        });
      }
      applied.push(file);
      log.info({ migration: file }, "applied migration");
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
    client.release();
  }
  return applied;
}
