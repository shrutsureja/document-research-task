import { z } from "zod";

/**
 * All environment variables, validated once at startup. Nothing else reads process.env.
 * See docs/deployment.md for what each one does.
 */
const providerName = z.enum(["anthropic", "openai"]);
export type ProviderName = z.infer<typeof providerName>;

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === "" ? undefined : v));

const booleanString = z.enum(["true", "false"]).transform((v) => v === "true");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required, e.g. postgres://app:app@localhost:5432/app"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  /** Defaults to true in production. Set false only to run the production build over plain http locally. */
  COOKIE_SECURE: booleanString.optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Directory of the static Next.js export. Express serves it when set. */
  STATIC_DIR: optionalString,

  LLM_PROVIDER: providerName.default("anthropic"),
  LLM_MODEL: z.string().min(1).default("claude-opus-5-5"),
  VISION_PROVIDER: providerName.optional(),
  VISION_MODEL: optionalString,
  EMBEDDING_PROVIDER: z.enum(["openai"]).default("openai"),
  EMBEDDING_MODEL: z.string().min(1).default("text-embedding-3-small"),
  EMBEDDING_DIMS: z.coerce.number().int().min(1).max(4000).default(1536),

  /**
   * Gate 1: the lowest raw cosine similarity a question's best match may have before the
   * app refuses without calling the model. Provisional until `pnpm eval --sweep` sets it.
   */
  SIMILARITY_CUTOFF: z.coerce.number().min(0).max(1).default(0.25),

  ANTHROPIC_API_KEY: optionalString,
  OPENAI_API_KEY: optionalString,
});

export interface Config {
  nodeEnv: "development" | "test" | "production";
  port: number;
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  databaseUrl: string;
  sessionSecret: string;
  cookieSecure: boolean;
  sessionTtlDays: number;
  staticDir: string | undefined;
  llm: { provider: ProviderName; model: string };
  vision: { provider: ProviderName; model: string };
  embedding: { provider: "openai"; model: string; dims: number };
  answer: { similarityCutoff: number };
  keys: { anthropic: string | undefined; openai: string | undefined };
}

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Parses an environment. Pure, so tests can pass their own. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join(".") || "env"}: ${i.message}`));
  }
  const e = parsed.data;
  const visionProvider = e.VISION_PROVIDER ?? e.LLM_PROVIDER;
  if (visionProvider !== e.LLM_PROVIDER && e.VISION_MODEL === undefined) {
    throw new ConfigError(["VISION_MODEL: required when VISION_PROVIDER differs from LLM_PROVIDER"]);
  }
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    databaseUrl: e.DATABASE_URL,
    sessionSecret: e.SESSION_SECRET,
    cookieSecure: e.COOKIE_SECURE ?? e.NODE_ENV === "production",
    sessionTtlDays: e.SESSION_TTL_DAYS,
    staticDir: e.STATIC_DIR,
    llm: { provider: e.LLM_PROVIDER, model: e.LLM_MODEL },
    vision: {
      provider: visionProvider,
      model: e.VISION_MODEL ?? e.LLM_MODEL,
    },
    embedding: { provider: e.EMBEDDING_PROVIDER, model: e.EMBEDDING_MODEL, dims: e.EMBEDDING_DIMS },
    answer: { similarityCutoff: e.SIMILARITY_CUTOFF },
    keys: { anthropic: e.ANTHROPIC_API_KEY, openai: e.OPENAI_API_KEY },
  };
}

/** Providers named in config whose API key is missing. The app starts, but those features return an error. */
export function missingProviderKeys(config: Config): ProviderName[] {
  const used = new Set<ProviderName>([config.llm.provider, config.vision.provider, config.embedding.provider]);
  return [...used].filter((p) => config.keys[p] === undefined);
}
