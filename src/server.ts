import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import type { Express } from "express";
import type { Embeddings } from "@langchain/core/embeddings";
import { buildAgent, createAskAgent, type AskAgent } from "./agent/graph.js";
import { createLlms, type Llms } from "./agent/llm.js";
import { invokeJson } from "./agent/json.js";
import { RerankScoresSchema, rerankPrompt } from "./agent/prompts.js";
import { buildApp, type AppDeps } from "./api/app.js";
import { AuditLogger, FileAuditSink } from "./audit/audit-logger.js";
import { ApiKeyStore } from "./auth/api-keys.js";
import { loadEnv, type Env } from "./config/env.js";
import { embeddingsConfigFromEnv, ensureIndex } from "./ingest/build-index.js";
import { KnowledgeService } from "./knowledge/knowledge-service.js";
import { createLogger } from "./logger.js";
import { createEmbeddings } from "./retrieval/embeddings.js";
import { HybridRetriever } from "./retrieval/hybrid.js";
import { IndexStore } from "./retrieval/index-store.js";
import { createReranker } from "./retrieval/reranker.js";
import type { Logger } from "pino";

/** Everything below the transports: index, retrieval and the access-controlled knowledge service. */
export async function createKnowledgeStack(
  env: Env,
  overrides: { logger?: Logger; store?: IndexStore; embeddings?: Embeddings; llms?: Llms } = {},
) {
  const logger = overrides.logger ?? createLogger(env.LOG_LEVEL);
  const embeddings = overrides.embeddings ?? createEmbeddings(embeddingsConfigFromEnv(env));
  const store =
    overrides.store ?? (await ensureIndex(env, { embeddings, log: (m) => logger.info(m) }));
  const llms = overrides.llms ?? createLlms(llmConfigFromEnv(env));
  const reranker = createReranker({
    kind: env.RERANKER,
    model: env.RERANKER_MODEL,
    apiKey: env.OPENROUTER_API_KEY,
    baseURL: env.OPENROUTER_BASE_URL,
    maxRetries: 3,
    llm: async (query, texts) => {
      const { value } = await invokeJson(
        llms.grader,
        rerankPrompt(query, texts),
        RerankScoresSchema,
        { scores: [] },
        { label: "rerank", logger },
      );
      return value.scores.map((s) => s / 10);
    },
  });
  const retriever = new HybridRetriever({ store, embeddings, reranker, logger });
  const knowledge = new KnowledgeService({
    store,
    retriever,
    minNotFoundLatencyMs: env.NOT_FOUND_MIN_LATENCY_MS,
    defaultTopK: env.RETRIEVAL_TOP_K,
    logger,
  });
  return { logger, store, knowledge, llms };
}

export function llmConfigFromEnv(env: Env) {
  return {
    model: env.LLM_MODEL,
    graderModel: env.LLM_GRADER_MODEL,
    apiKey: env.OPENROUTER_API_KEY,
    baseURL: env.OPENROUTER_BASE_URL,
    temperature: env.LLM_TEMPERATURE,
    timeoutMs: env.LLM_TIMEOUT_MS,
    maxRetries: env.LLM_MAX_RETRIES,
    appUrl: env.APP_URL,
    appTitle: env.APP_TITLE,
  };
}

/** Composition root. Tests inject fakes through `overrides`. */
export async function createApp(
  overrides: Partial<AppDeps> & { agent?: AskAgent; embeddings?: Embeddings; llms?: Llms } = {},
): Promise<{ app: Express; deps: AppDeps }> {
  const env = overrides.env ?? loadEnv();
  const stack = await createKnowledgeStack(env, {
    logger: overrides.logger,
    store: overrides.store,
    embeddings: overrides.embeddings,
    llms: overrides.llms,
  });
  const knowledge = overrides.knowledge ?? stack.knowledge;
  const keys =
    overrides.keys ??
    ApiKeyStore.fromFile(env.API_KEYS_PATH, {
      onWarning: (m) => stack.logger.warn(m),
    });
  const audit = overrides.audit ?? new AuditLogger(new FileAuditSink(env.AUDIT_LOG_PATH));
  const agent =
    overrides.agent ??
    createAskAgent(
      buildAgent({
        knowledge,
        llms: stack.llms,
        topK: env.RETRIEVAL_TOP_K,
        threshold: env.RELEVANCE_THRESHOLD,
        logger: stack.logger,
      }),
    );
  const deps: AppDeps = {
    env,
    store: stack.store,
    keys,
    knowledge,
    agent,
    audit,
    logger: stack.logger,
  };
  return { app: buildApp(deps), deps };
}

async function main(): Promise<void> {
  if (existsSync(".env")) dotenv.config({ quiet: true });
  let started: Awaited<ReturnType<typeof createApp>>;
  try {
    started = await createApp();
  } catch (e) {
    // ConfigError messages list field names only, never values.
    console.error(`startup failed: ${(e as Error).message}`);
    process.exit(1);
  }
  const { app, deps } = started;
  const server = app.listen(deps.env.PORT, () => {
    deps.logger.info({ port: deps.env.PORT, model: deps.env.LLM_MODEL }, "server listening");
  });
  const shutdown = () => {
    deps.logger.info("shutting down");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
