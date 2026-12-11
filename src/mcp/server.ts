import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Logger } from "pino";
import { z } from "zod";
import type { AuditHandle, AuditLogger } from "../audit/audit-logger.js";
import type { Tool } from "../audit/types.js";
import { NOT_FOUND_MESSAGE } from "../domain/constants.js";
import type { Principal } from "../domain/types.js";
import { InvalidInputError, type KnowledgeService } from "../knowledge/knowledge-service.js";

export const SERVER_NAME = "secure-knowledge-assistant";
export const SERVER_VERSION = "1.0.0";

export interface McpDeps {
  knowledge: KnowledgeService;
  audit: AuditLogger;
  principal: Principal; // bound per HTTP request / per stdio process
  channel: "mcp-http" | "mcp-stdio";
  /** stdio: re-check the key on every call, so revocation applies to a running session. */
  revalidate?: () => Principal | null;
  logger?: Logger;
}

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

const text = (t: string, isError = false): ToolResult => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError: true } : {}),
});

export function createMcpServer(deps: McpDeps): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  /** One audit entry per call, a fresh request id, and uniform error handling. */
  async function run(
    tool: Tool,
    query: string | null,
    body: (principal: Principal, h: AuditHandle) => Promise<ToolResult>,
  ): Promise<ToolResult> {
    const principal = deps.revalidate ? deps.revalidate() : deps.principal;
    const h = deps.audit.begin({
      request_id: randomUUID(),
      channel: deps.channel,
      tool,
      principal,
      query,
    });
    if (!principal) {
      h.end({ outcome: "unauthorized" });
      return text("unauthorized", true);
    }
    try {
      return await body(principal, h);
    } catch (e) {
      if (e instanceof InvalidInputError) {
        h.end({ outcome: "bad_request" });
        return text("invalid input", true);
      }
      deps.logger?.error({ err: e, tool }, "mcp tool failed");
      h.end({ outcome: "error", error_code: "internal" });
      return text("internal error", true);
    }
  }

  server.registerTool(
    "search_knowledge",
    {
      description:
        "Search company documents you have access to. Returns the most relevant sections with their document id, section id, version and text. Cite doc_id and section_id when you use a result.",
      inputSchema: {
        query: z.string().min(1).max(1000),
        top_k: z.number().int().min(1).max(10).optional(),
      },
    },
    ({ query, top_k }) =>
      run("search_knowledge", query, async (principal, h) => {
        const res = await deps.knowledge.search(principal, query, { topK: top_k });
        const results = res.chunks.map(({ chunk: c, score }) => ({
          doc_id: c.docId,
          title: c.title,
          section_id: c.sectionId,
          section_title: c.sectionTitle,
          version: c.version,
          date: c.date,
          score: Math.round(score * 10000) / 10000,
          text: c.rawText,
        }));
        h.end({
          outcome: results.length > 0 ? "ok" : "not_found",
          result_count: results.length,
          doc_ids: results.map((r) => r.doc_id),
          rerank_fallback: res.rerankFallback,
        });
        if (results.length === 0) {
          return {
            content: [{ type: "text", text: NOT_FOUND_MESSAGE }],
            structuredContent: { results: [] },
          };
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ results }) }],
          structuredContent: { results },
        };
      }),
  );

  server.registerTool(
    "get_document_section",
    {
      description:
        "Get the full text of one section of a document you have access to. Use ids from list_sources or search_knowledge.",
      inputSchema: {
        doc_id: z.string().min(1).max(200),
        section_id: z.string().min(1).max(200),
      },
    },
    ({ doc_id, section_id }) =>
      run("get_document_section", `${doc_id}#${section_id}`, async (principal, h) => {
        const found = await deps.knowledge.getSection(principal, doc_id, section_id);
        if (!found.ok) {
          h.end({ outcome: "not_found", result_count: 0 });
          return text(NOT_FOUND_MESSAGE, true); // identical for missing, restricted and malformed ids
        }
        h.end({ outcome: "ok", result_count: 1, doc_ids: [found.value.doc_id] });
        return {
          content: [{ type: "text", text: JSON.stringify(found.value) }],
          structuredContent: { ...found.value },
        };
      }),
  );

  server.registerTool(
    "list_sources",
    {
      description: "List the documents and sections you have access to.",
      inputSchema: {},
    },
    () =>
      run("list_sources", null, async (principal, h) => {
        const sources = deps.knowledge.listSources(principal);
        h.end({ outcome: "ok", result_count: sources.length });
        return {
          content: [{ type: "text", text: JSON.stringify({ sources }) }],
          structuredContent: { sources },
        };
      }),
  );

  return server;
}
