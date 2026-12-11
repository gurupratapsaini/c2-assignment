import { existsSync } from "node:fs";
import dotenv from "dotenv";
import { z } from "zod";

export class ConfigError extends Error {
  constructor(public issues: { field: string; reason: string }[]) {
    super(`Invalid configuration: ${issues.map((i) => `${i.field} (${i.reason})`).join(", ")}`);
    this.name = "ConfigError";
  }
}

const DEFAULT_LOCAL_EMBEDDINGS_MODEL = "Xenova/bge-small-en-v1.5";
const DEFAULT_OPENROUTER_EMBEDDINGS_MODEL = "nvidia/nemotron-3.5-embed-8b:free";

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v === "" ? undefined : v);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

export const EnvSchema = z.object({
  OPENROUTER_API_KEY: z.string().min(1),
  OPENROUTER_BASE_URL: z.string().url().default("https://openrouter.ai/api/v1"),
  APP_URL: z.string().default("http://localhost:8080"),
  APP_TITLE: z.string().default("Secure Knowledge Assistant"),
  LLM_MODEL: z.string().min(1).default("nvidia/nemotron-3.5-super-vl:free"),
  LLM_GRADER_MODEL: optionalString,
  LLM_TEMPERATURE: z.coerce.number().min(0).max(2).default(0),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
  LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
  EMBEDDINGS_PROVIDER: z.enum(["openrouter", "local"]).default("openrouter"),
  EMBEDDINGS_MODEL: optionalString,
  EMBEDDINGS_BATCH_SIZE: z.coerce.number().int().min(1).max(128).default(16),
  EMBEDDINGS_QUERY_PREFIX: z.string().default(""),
  EMBEDDINGS_DOC_PREFIX: z.string().default(""),
  RERANKER: z.enum(["openrouter", "local", "llm", "none"]).default("openrouter"),
  RERANKER_MODEL: z.string().min(1).default("nvidia/nemotron-3.5-rerank-8b:free"),
  RELEVANCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.08),
  RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(10).default(5),
  CHUNK_STRATEGY: z.enum(["subsection", "chapter"]).default("subsection"),
  DOCS_DIR: z.string().default("./sample_docs"),
  INDEX_PATH: z.string().default("./data/index.json"),
  API_KEYS_PATH: z.string().default("./config/api-keys.json"),
  AUDIT_LOG_PATH: z.string().default("./logs/audit.jsonl"),
  LOG_LEVEL: z.string().default("info"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  NOT_FOUND_MIN_LATENCY_MS: z.coerce.number().int().min(0).default(0),
  SKA_API_KEY: optionalString,
});

export type RawEnv = z.infer<typeof EnvSchema>;
export type Env = Omit<RawEnv, "LLM_GRADER_MODEL" | "EMBEDDINGS_MODEL" | "SKA_API_KEY"> & {
  LLM_GRADER_MODEL: string;
  EMBEDDINGS_MODEL: string;
  SKA_API_KEY?: string;
};

/** Validates the config. Error messages list field names and reasons, never values. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => ({
        field: i.path.join(".") || "(root)",
        reason: i.code === "invalid_type" ? "missing or wrong type" : i.code,
      })),
    );
  }
  const raw = parsed.data;
  return {
    ...raw,
    LLM_GRADER_MODEL: raw.LLM_GRADER_MODEL ?? raw.LLM_MODEL,
    EMBEDDINGS_MODEL:
      raw.EMBEDDINGS_MODEL ??
      (raw.EMBEDDINGS_PROVIDER === "local"
        ? DEFAULT_LOCAL_EMBEDDINGS_MODEL
        : DEFAULT_OPENROUTER_EMBEDDINGS_MODEL),
  };
}

let cached: Env | undefined;

function getEnv(): Env {
  if (!cached) {
    if (existsSync(".env")) dotenv.config({ quiet: true });
    cached = Object.freeze(loadEnv());
  }
  return cached;
}

/** `loadEnv()` run lazily, the first time a property is read. */
export const env: Readonly<Env> = new Proxy({} as Env, {
  get: (_t, prop) => (getEnv() as Record<string | symbol, unknown>)[prop],
  has: (_t, prop) => prop in getEnv(),
  ownKeys: () => Reflect.ownKeys(getEnv()),
  getOwnPropertyDescriptor: (_t, prop) => {
    const d = Object.getOwnPropertyDescriptor(getEnv(), prop);
    return d ? { ...d, configurable: true } : undefined;
  },
});

/** Test hook: forget the cached env. */
export function resetEnvCache(): void {
  cached = undefined;
}
