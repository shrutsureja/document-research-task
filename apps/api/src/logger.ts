import pino, { type Logger } from "pino";

export type { Logger };

/**
 * The app logger. Log ids and counts only: never document text, page images, prompts or keys.
 * Request and response bodies are never logged; auth headers and cookies are redacted.
 */
export function createLogger(level: string): Logger {
  return pino({
    level,
    redact: {
      paths: ["req.headers.cookie", "req.headers.authorization", 'res.headers["set-cookie"]'],
      remove: true,
    },
  });
}
