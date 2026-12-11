import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Express, RequestHandler } from "express";
import type { Logger } from "pino";
import type { AuditLogger } from "../audit/audit-logger.js";
import { authMiddleware } from "../auth/middleware.js";
import type { ApiKeyStore } from "../auth/api-keys.js";
import type { KnowledgeService } from "../knowledge/knowledge-service.js";
import { createMcpServer } from "./server.js";

/**
 * Stateless Streamable HTTP: each POST gets its own McpServer bound to the caller's principal, so
 * nothing carries over between requests and revocation applies to the next call.
 */
export function mountMcp(
  app: Express,
  deps: { keys: ApiKeyStore; audit: AuditLogger; knowledge: KnowledgeService; logger?: Logger },
): void {
  const handler: RequestHandler = async (req, res) => {
    const principal = req.principal;
    if (!principal) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const server = createMcpServer({
      knowledge: deps.knowledge,
      audit: deps.audit,
      principal,
      channel: "mcp-http",
      logger: deps.logger,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      deps.logger?.error({ err: e }, "mcp request failed");
      if (!res.headersSent) res.status(500).json({ error: "internal_error" });
    }
  };

  app.post("/mcp", authMiddleware(deps.keys, deps.audit, "mcp-http", null), handler);
  const notAllowed: RequestHandler = (_req, res) => {
    res.status(405).set("Allow", "POST").json({ error: "method_not_allowed" });
  };
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);
}
