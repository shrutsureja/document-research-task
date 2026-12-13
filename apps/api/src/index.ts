import { fileURLToPath } from "node:url";
import { createApp } from "./app";
import { ConfigError, loadConfig, missingProviderKeys, type Config } from "./config";
import { migrate } from "./db/migrate";
import { closePool, initPool } from "./db/pool";
import { createLogger } from "./logger";

async function main(): Promise<void> {
  let config: Config;
  try {
    config = loadConfig(process.env);
  } catch (err: unknown) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\nSee .env.example and docs/deployment.md.\n`);
      process.exit(1);
    }
    throw err;
  }
  const log = createLogger(config.logLevel);

  const missing = missingProviderKeys(config);
  if (missing.length > 0) {
    log.warn(
      { providers: missing },
      "API keys missing for configured providers: uploads and questions will return an error until they are set",
    );
  }

  initPool(config.databaseUrl);
  // Works from src/ (tsx) and from dist/ (the build copies migrations next to the bundle).
  await migrate(fileURLToPath(new URL("./db/migrations/", import.meta.url)), log);

  const app = createApp(config, log);
  const server = app.listen(config.port, () => {
    log.info({ port: config.port, provider: config.llm.provider, model: config.llm.model }, "listening");
  });

  const shutdown = (signal: string): void => {
    log.info({ signal }, "shutting down");
    server.close(() => {
      closePool()
        .then(() => process.exit(0))
        .catch((err: unknown) => {
          log.error({ err }, "error closing database pool");
          process.exit(1);
        });
    });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  process.stderr.write(`Startup failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
