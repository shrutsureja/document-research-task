import { existsSync } from "node:fs";
import { join } from "node:path";
import cookieParser from "cookie-parser";
import express, { type Express } from "express";
import { pinoHttp } from "pino-http";
import type { Config } from "./config";
import { apiNotFound, errorHandler } from "./http/errors";
import type { Logger } from "./logger";
import { authRouter } from "./routes/auth";
import { chatsRouter } from "./routes/chats";
import { documentsRouter } from "./routes/documents";
import { reembedVersion } from "./ingest/reembed";
import { createProviders, type Providers } from "./providers";

/** Builds the Express app: the API under /api and, when configured, the static web build. */
export interface AppDeps {
  /** Called after an upload is queued, so the ingestion worker starts at once. */
  onUploaded?: () => void;
  /** Model providers; built from config when not given. Tests pass fakes. */
  providers?: Pick<Providers, "chat" | "embedding">;
}

export function createApp(config: Config, log: Logger, deps: AppDeps = {}): Express {
  const providers = deps.providers ?? createProviders(config);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use(
    pinoHttp({
      logger: log,
      // Log method, path and status only: never bodies or query strings.
      serializers: {
        req: (req: { method: string; url: string }) => ({ method: req.method, path: req.url.split("?")[0] }),
        res: (res: { statusCode: number }) => ({ status: res.statusCode }),
      },
      autoLogging: { ignore: (req) => !(req.url ?? "").startsWith("/api") },
    }),
  );

  const api = express.Router();
  api.use(express.json({ limit: "100kb" }));
  api.use(cookieParser(config.sessionSecret));
  api.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  api.get("/health", (_req, res) => {
    res.json({ ok: true });
  });
  api.use("/auth", authRouter(config));
  api.use(
    "/docs",
    documentsRouter({
      onUploaded: deps.onUploaded ?? (() => undefined),
      embeddingModel: providers.embedding.model,
      startReembed: (userId, versionId) => {
        reembedVersion(userId, versionId, providers.embedding, log.child({ component: "reembed" })).catch(
          (err: unknown) => log.error({ err }, "re-embed error"),
        );
      },
    }),
  );
  api.use(
    "/chats",
    chatsRouter({
      chat: providers.chat,
      embedding: providers.embedding,
      similarityCutoff: config.answer.similarityCutoff,
      log: log.child({ component: "answer" }),
    }),
  );
  api.use(apiNotFound);
  app.use("/api", api);

  if (config.staticDir) {
    const dir = config.staticDir;
    app.use(express.static(dir, { extensions: ["html"], index: "index.html" }));
    const notFoundPage = join(dir, "404.html");
    app.use((_req, res) => {
      if (existsSync(notFoundPage)) res.status(404).sendFile(notFoundPage);
      else res.status(404).send("Not found");
    });
  }

  app.use(errorHandler(log));
  return app;
}
