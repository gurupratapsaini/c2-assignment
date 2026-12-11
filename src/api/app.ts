import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { pinoHttp } from "pino-http";
import type { Logger } from "pino";
import type { AskAgent } from "../agent/graph.js";
import type { AuditLogger } from "../audit/audit-logger.js";
import type { ApiKeyStore } from "../auth/api-keys.js";
import { requestIdMiddleware } from "../auth/middleware.js";
import type { Env } from "../config/env.js";
import type { KnowledgeService } from "../knowledge/knowledge-service.js";
import { mountMcp } from "../mcp/http.js";
import type { IndexStore } from "../retrieval/index-store.js";
import { askRouter } from "./routes/ask.js";

export interface AppDeps {
  env: Env;
  store: IndexStore;
  keys: ApiKeyStore;
  knowledge: KnowledgeService;
  agent: AskAgent;
  audit: AuditLogger;
  logger: Logger;
}

export function buildApp(deps: AppDeps & { askTimeoutMs?: number }): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));
  app.use(requestIdMiddleware());
  app.use(
    pinoHttp({
      logger: deps.logger,
      genReqId: (req) => (req as Request).requestId,
      // Method, path, status and latency only: never bodies or headers.
      serializers: {
        req: (req: Request) => ({ id: req.id, method: req.method, url: req.url?.split("?")[0] }),
        res: (res: Response) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      llm_model: deps.env.LLM_MODEL,
      index: {
        chunks: deps.store.chunks.length,
        built_at: deps.store.manifest.builtAt,
        strategy: deps.store.manifest.chunkStrategy,
      },
    });
  });

  app.use(
    askRouter({
      keys: deps.keys,
      audit: deps.audit,
      agent: deps.agent,
      logger: deps.logger,
      timeoutMs: deps.askTimeoutMs,
    }),
  );
  mountMcp(app, {
    keys: deps.keys,
    audit: deps.audit,
    knowledge: deps.knowledge,
    logger: deps.logger,
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  // Never sends err.message to clients.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = err as { type?: string; status?: number } | undefined;
    if (e?.type === "entity.parse.failed" || e?.type === "entity.too.large") {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    deps.logger.error({ err }, "unhandled error");
    if (!res.headersSent) res.status(500).json({ error: "internal_error" });
  });

  return app;
}
