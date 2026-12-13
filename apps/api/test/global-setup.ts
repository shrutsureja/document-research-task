import { fileURLToPath } from "node:url";
import { migrate } from "../src/db/migrate";
import { closePool, initPool } from "../src/db/pool";
import { createLogger } from "../src/logger";
import { resetTestDatabase, TEST_DATABASE_URL } from "./db";

/** Once per run: fresh test database, all migrations applied. */
export default async function setup(): Promise<void> {
  try {
    await resetTestDatabase();
  } catch (err: unknown) {
    throw new Error(
      `Integration tests need Postgres at ${TEST_DATABASE_URL}. Start it with: docker compose up -d db\n${String(err)}`,
      { cause: err },
    );
  }
  initPool(TEST_DATABASE_URL);
  await migrate(fileURLToPath(new URL("../src/db/migrations/", import.meta.url)), createLogger("silent"));
  await closePool();
}
