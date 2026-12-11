import { Router } from "express";
import { z } from "zod";
import type { AuditLogger } from "../../audit/audit-logger.js";
import { LlmUnavailableError } from "../../agent/llm.js";
import type { AskAgent } from "../../agent/graph.js";
import { authMiddleware } from "../../auth/middleware.js";
import type { ApiKeyStore } from "../../auth/api-keys.js";
import { QUESTION_MAX_CHARS } from "../../domain/constants.js";
import type { Logger } from "pino";

// Strict: a body that includes `team` (or anything else unknown) is rejected, so S1 is visible.
const AskBody = z.strictObject({ question: z.string().trim().min(1).max(QUESTION_MAX_CHARS) });

const ASK_TIMEOUT_MS = 120_000;

export function askRouter(deps: {
  keys: ApiKeyStore;
  audit: AuditLogger;
  agent: AskAgent;
  logger?: Logger;
  timeoutMs?: number;
}): Router {
  const router = Router();
  router.post("/ask", authMiddleware(deps.keys, deps.audit, "api", "ask"), async (req, res) => {
    const principal = req.principal!;
    const parsed = AskBody.safeParse(req.body);
    const rawQuery =
      typeof (req.body as { question?: unknown } | undefined)?.question === "string"
        ? (req.body as { question: string }).question
        : null;
    const h = deps.audit.begin({
      request_id: req.requestId,
      channel: "api",
      tool: "ask",
      principal,
      query: rawQuery,
    });
    if (!parsed.success) {
      h.end({ outcome: "bad_request" });
      res.status(400).json({
        error: "bad_request",
        details: parsed.error.issues.map((i) => ({
          path: i.path.length > 0 ? i.path.join(".") : "(body)",
          code: i.code,
        })),
      });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("timeout")),
      deps.timeoutMs ?? ASK_TIMEOUT_MS,
    );
    const onClose = () => {
      if (!res.writableEnded) controller.abort(new Error("client_disconnected"));
    };
    res.on("close", onClose);
    try {
      const r = await deps.agent.run(principal, parsed.data.question, {
        requestId: req.requestId,
        signal: controller.signal,
      });
      h.end({
        outcome: r.status,
        result_count: r.citations.length,
        doc_ids: r.docIds,
        rewrites: r.rewrites,
        rerank_fallback: r.rerankFallback,
      });
      res.status(200).json({
        status: r.status,
        answer: r.answer,
        citations: r.citations,
        request_id: req.requestId,
      });
    } catch (e) {
      if (controller.signal.aborted) {
        h.end({ outcome: "error", error_code: "timeout" });
        if (!res.writableEnded && !res.destroyed)
          res.status(503).json({ error: "service_unavailable" });
        return;
      }
      if (e instanceof LlmUnavailableError) {
        h.end({ outcome: "error", error_code: e.code });
        res.status(503).json({ error: "service_unavailable" });
        return;
      }
      deps.logger?.error({ err: e }, "ask failed");
      h.end({ outcome: "error", error_code: "internal" });
      res.status(500).json({ error: "internal_error" });
    } finally {
      clearTimeout(timer);
      res.off("close", onClose);
    }
  });
  return router;
}
