// Test-only helpers. Integration tests run against a real Postgres (docker compose up db),
// in a separate database so they never touch development data.
import pg from "pg";
import { loadConfig, type Config } from "../src/config";
import { getPool, initPool } from "../src/db/pool";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://app:app@localhost:5432/app_test";

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: TEST_DATABASE_URL,
    SESSION_SECRET: "test-session-secret-that-is-long-enough",
    ...overrides,
  });
}

/** Creates the test database if it doesn't exist and wipes its schema. */
export async function resetTestDatabase(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  if (!/^[a-z0-9_]+_test$/.test(dbName)) throw new Error(`refusing to reset non-test database "${dbName}"`);
  const adminUrl = new URL(TEST_DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    // CREATE DATABASE can't take a parameter; the name is checked against a strict pattern above.
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${dbName}`);
  } finally {
    await admin.end();
  }
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await client.end();
  }
}

export async function truncateAll(): Promise<void> {
  await getPool().query(
    "TRUNCATE users, sessions, documents, document_versions, pages, chunks, chats, messages RESTART IDENTITY CASCADE",
  );
}

export function useTestPool(): pg.Pool {
  return initPool(TEST_DATABASE_URL);
}
