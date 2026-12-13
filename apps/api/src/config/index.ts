import { z } from "zod";

/**
 * All environment variables, validated once at startup. Nothing else reads process.env.
 * See docs/deployment.md for what each one does.
 */
const providerName = z.enum(["anthropic", "openai", "gemini"]);
export type ProviderName = z.infer<typeof providerName>;
const embeddingProviderName = z.enum(["openai", "gemini"]);
export type EmbeddingProviderName = z.infer<typeof embeddingProviderName>;

/** The chat model used when LLM_MODEL isn't set: the one each provider was evaluated with. */
export const DEFAULT_CHAT_MODEL: Record<ProviderName, string> = {
  anthropic: "claude-opus-5-5",
  openai: "gpt-6.3-astra",
  gemini: "gemini-3.5-flash-lite",
};

export const DEFAULT_EMBEDDING_MODEL: Record<EmbeddingProviderName, string> = {
  openai: "text-embedding-3-small",
  gemini: "gemini-embedding-2",
};

/**
 * Gate 1 cutoffs chosen from `pnpm eval --sweep` per embedding model (docs/evals.md):
 * similarities spread differently for each model, so one number doesn't fit all.
 * A model not listed here needs SIMILARITY_CUTOFF set explicitly.
 */
export const SIMILARITY_CUTOFFS: Record<string, number> = {
  "text-embedding-3-small": 0.2,
  // Gemini similarities run higher: off-topic 0.53-0.56, lowest answerable 0.67 (docs/evals.md).
  "gemini-embedding-2": 0.6,
};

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

  /** Chat model provider and model. CHAT_PROVIDER / CHAT_MODEL are accepted as aliases. */
  LLM_PROVIDER: providerName.optional(),
  LLM_MODEL: optionalString,
  CHAT_PROVIDER: providerName.optional(),
  CHAT_MODEL: optionalString,
  VISION_PROVIDER: providerName.optional(),
  VISION_MODEL: optionalString,
  EMBEDDING_PROVIDER: embeddingProviderName.optional(),
  EMBEDDING_MODEL: optionalString,
  EMBEDDING_DIMS: z.coerce.number().int().min(1).max(4000).default(1536),

  /**
   * Gate 1: the lowest raw cosine similarity a question's best match may have before the
   * app refuses without calling the model. Defaults per embedding model (SIMILARITY_CUTOFFS).
   */
  SIMILARITY_CUTOFF: z.coerce.number().min(0).max(1).optional(),

  ANTHROPIC_API_KEY: optionalString,
  OPENAI_API_KEY: optionalString,
  GEMINI_API_KEY: optionalString,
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
  embedding: { provider: EmbeddingProviderName; model: string; dims: number };
  answer: { similarityCutoff: number };
  keys: Record<ProviderName, string | undefined>;
}

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Two names for one setting may both be set only to the same value. */
function aliasConflict(name: string, value: string | undefined, alias: string, aliasValue: string | undefined): string | undefined {
  return value !== undefined && aliasValue !== undefined && value !== aliasValue
    ? `${name} and ${alias} are the same setting but disagree ("${value}" vs "${aliasValue}"). Set only ${name}.`
    : undefined;
}

/** Which vendor a model id obviously belongs to, from its name; undefined when unsure. */
function vendorOf(model: string): ProviderName | undefined {
  if (model.startsWith("claude-")) return "anthropic";
  if (model.startsWith("gemini-")) return "gemini";
  if (/^(gpt-|o\d|text-embedding-)/.test(model)) return "openai";
  return undefined;
}

/** A clear startup error for e.g. a Claude model id with a Gemini provider. */
function vendorMismatch(name: string, model: string, provider: ProviderName): string | undefined {
  const vendor = vendorOf(model);
  return vendor === undefined || vendor === provider
    ? undefined
    : `${name}: "${model}" is an ${vendor} model, but its provider is ${provider}. Set ${name} to a ${provider} model, or unset it for the default.`;
}

/** Parses an environment. Pure, so tests can pass their own. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join(".") || "env"}: ${i.message}`));
  }
  const e = parsed.data;
  const keys: Record<ProviderName, string | undefined> = {
    anthropic: e.ANTHROPIC_API_KEY,
    openai: e.OPENAI_API_KEY,
    gemini: e.GEMINI_API_KEY,
  };
  // With only a Gemini key, Gemini is the default for everything (the free-key path).
  const onlyGemini = keys.gemini !== undefined && keys.anthropic === undefined && keys.openai === undefined;
  const conflicts = [
    aliasConflict("LLM_PROVIDER", e.LLM_PROVIDER, "CHAT_PROVIDER", e.CHAT_PROVIDER),
    aliasConflict("LLM_MODEL", e.LLM_MODEL, "CHAT_MODEL", e.CHAT_MODEL),
  ].filter((m): m is string => m !== undefined);
  if (conflicts.length > 0) throw new ConfigError(conflicts);
  const chatProvider = e.LLM_PROVIDER ?? e.CHAT_PROVIDER ?? (onlyGemini ? "gemini" : "anthropic");
  const chatModel = e.LLM_MODEL ?? e.CHAT_MODEL ?? DEFAULT_CHAT_MODEL[chatProvider];
  const visionProvider = e.VISION_PROVIDER ?? chatProvider;
  const visionModel = e.VISION_MODEL ?? (visionProvider === chatProvider ? chatModel : DEFAULT_CHAT_MODEL[visionProvider]);
  const embeddingProvider = e.EMBEDDING_PROVIDER ?? (onlyGemini ? "gemini" : "openai");
  const embeddingModel = e.EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL[embeddingProvider];
  const mismatches = [
    vendorMismatch(e.LLM_MODEL === undefined && e.CHAT_MODEL !== undefined ? "CHAT_MODEL" : "LLM_MODEL", chatModel, chatProvider),
    vendorMismatch("VISION_MODEL", visionModel, visionProvider),
    vendorMismatch("EMBEDDING_MODEL", embeddingModel, embeddingProvider),
  ].filter((m): m is string => m !== undefined);
  if (mismatches.length > 0) throw new ConfigError(mismatches);
  const cutoff = e.SIMILARITY_CUTOFF ?? SIMILARITY_CUTOFFS[embeddingModel];
  if (cutoff === undefined) {
    throw new ConfigError([
      `SIMILARITY_CUTOFF: required for EMBEDDING_MODEL=${embeddingModel}, which has no evaluated cutoff. Run \`pnpm eval --sweep\` to choose one (docs/evals.md).`,
    ]);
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
    llm: { provider: chatProvider, model: chatModel },
    vision: { provider: visionProvider, model: visionModel },
    embedding: { provider: embeddingProvider, model: embeddingModel, dims: e.EMBEDDING_DIMS },
    answer: { similarityCutoff: cutoff },
    keys,
  };
}

/** Providers named in config whose API key is missing. The app starts, but those features return an error. */
export function missingProviderKeys(config: Config): ProviderName[] {
  const used = new Set<ProviderName>([config.llm.provider, config.vision.provider, config.embedding.provider]);
  return [...used].filter((p) => config.keys[p] === undefined);
}
