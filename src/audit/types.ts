import type { Team } from "../domain/types.js";

export type Channel = "api" | "mcp-http" | "mcp-stdio";
export type Tool = "ask" | "search_knowledge" | "get_document_section" | "list_sources";
export type Outcome =
  | "answered"
  | "refused" // ask
  | "ok"
  | "not_found" // tools
  | "unauthorized"
  | "bad_request"
  | "error";

export interface AuditEntry {
  ts: string; // ISO 8601 UTC
  request_id: string;
  channel: Channel;
  tool: Tool | null; // null if unauthorized before the tool was known (HTTP MCP)
  key_id: string | null; // key record name; null if no valid key
  team: Team | null;
  query: string | null; // the caller's own input; trimmed, control chars removed, <= QUERY_LOG_MAX_CHARS
  outcome: Outcome;
  result_count: number;
  doc_ids: string[]; // docs the caller MAY see that were returned or cited
  latency_ms: number;
  rerank_fallback?: boolean;
  rewrites?: number; // ask only
  error_code?: string; // short code, e.g. "llm_timeout"; never a message
}
