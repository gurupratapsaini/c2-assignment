# P3 MCP Server: Detailed Specs

Tasks: T3.1–T3.4 in [tasks.md](../tasks.md). Shared definitions: [contracts.md](../contracts.md) (C2 constants, C5 errors, C6 audit).
SDK: `@modelcontextprotocol/sdk` (`McpServer`, `StreamableHTTPServerTransport`, `StdioServerTransport`). Check the exact import paths against the installed version at the start of T3.1.

---

## T3.1 Tool definitions

**Factory**

```ts
// src/mcp/server.ts
export function createMcpServer(deps: {
  knowledge: KnowledgeService;
  audit: AuditLogger;
  principal: Principal;              // bound per HTTP request / per stdio process
  channel: "mcp-http" | "mcp-stdio";
  revalidate?: () => Principal | null;   // stdio: re-check the key on every call
}): McpServer;
```

Server info: `{ name: "secure-knowledge-assistant", version: <package.json version> }`.

### Tool `search_knowledge`

| | |
| --- | --- |
| Description (shown to the model) | "Search company documents you have access to. Returns the most relevant sections with their document id, section id, version and text. Cite doc_id and section_id when you use a result." |
| Input schema | `{ query: z.string().min(1).max(1000), top_k: z.number().int().min(1).max(10).optional() }` |
| Success | `content: [{type:"text", text: JSON.stringify({results})}]`, `structuredContent: {results}` |
| `results[]` item | `{ doc_id, title, section_id, section_title, version, date, score, text }` (`text` = `rawText`; `score` rounded to 4 decimal places) |
| No results | `isError: false`, `content: [{type:"text", text: NOT_FOUND_MESSAGE}]`, `structuredContent: {results: []}` |
| Audit | `tool:"search_knowledge"`, `query: query`, `outcome: ok \| not_found`, `result_count`, `doc_ids`, `rerank_fallback` |

### Tool `get_document_section`

| | |
| --- | --- |
| Description | "Get the full text of one section of a document you have access to. Use ids from list_sources or search_knowledge." |
| Input schema | `{ doc_id: z.string().min(1).max(200), section_id: z.string().min(1).max(200) }` |
| Success | `content: [{type:"text", text: JSON.stringify(section)}]`, `structuredContent: section` (a `SectionView`) |
| Not found (missing **or** restricted **or** bad format) | `isError: true`, `content: [{type:"text", text: NOT_FOUND_MESSAGE}]`, no `structuredContent` |
| Audit | `query: "${doc_id}#${section_id}"`, `outcome: ok \| not_found`, `result_count: 1 \| 0`, `doc_ids: [doc_id]` **only when ok** |

### Tool `list_sources`

| | |
| --- | --- |
| Description | "List the documents and sections you have access to." |
| Input schema | `{}` |
| Success | `content: [{type:"text", text: JSON.stringify({sources})}]`, `structuredContent: {sources}` (`SourceView[]`) |
| Audit | `query: null`, `outcome: ok`, `result_count: sources.length`, `doc_ids: []` (not needed) |

**Rules for all tools**
- **No `team`, `role`, `user` or `api_key` field in any schema** (S1). A test reads the tool list and checks this.
- The principal comes only from `deps.principal` (or from `revalidate()` in stdio mode). If `revalidate()` returns null → `isError: true`, text `"unauthorized"`, audit `unauthorized`.
- Errors thrown by the service are caught: `InvalidInputError` → `isError: true` with text `"invalid input"` and audit `bad_request`; anything else → `"internal error"` with audit `error`, and the full error goes to the pino log only.
- Every call writes exactly one audit entry with a new `request_id`.
- Tool results never contain text from docs the principal can't see. This follows from the knowledge service and is checked again in T3.4.

---

## T3.2 Streamable HTTP transport

**Mount:** `app.post("/mcp", authMiddleware, mcpHandler)`; `GET /mcp` and `DELETE /mcp` → 405 `{"error":"method_not_allowed"}`.

**Mode:** **stateless**. Each POST creates a new `McpServer` bound to `req.principal` and a `StreamableHTTPServerTransport({ sessionIdGenerator: undefined })`, connects them, calls `transport.handleRequest(req, res, req.body)`, and closes both when `res` emits `close`. Because there's no session state, a key can't be reused across sessions, and revocation applies to the next request.

**Auth middleware** (shared with `/ask`; defined in T5.1 at `src/auth/middleware.ts`)
- Reads `x-api-key`, else `Authorization: Bearer <key>`.
- `store.resolve(raw)` returns null → `401 UNAUTHORIZED_BODY` and an audit entry `{channel: "mcp-http", tool: null, key_id: null, team: null, query: null, outcome: "unauthorized"}`. The MCP layer is never reached.
- Sets `req.principal` and `req.requestId`.

**Tests**: covered in T3.4.

---

## T3.3 stdio transport

**Entry point:** `src/mcp/stdio.ts`, run by `npm run mcp:stdio` (and `node dist/mcp/stdio.js` in Docker).

**Behaviour**
- Load the env, index (`ensureIndex`), key store and knowledge service.
- `principal = store.resolve(process.env.SKA_API_KEY)`. If null: write `"unauthorized: set SKA_API_KEY to a valid key"` to **stderr** and exit with code 1. Never print the key.
- `revalidate = () => store.resolve(process.env.SKA_API_KEY)`, which re-reads the key file on every call (so revoking a key stops a running stdio session).
- All logging goes to **stderr** (stdout is the MCP channel). Set pino's destination to `2`.
- README snippet for Claude Desktop / Claude Code:

```json
{
  "mcpServers": {
    "secure-knowledge": {
      "command": "npx",
      "args": ["tsx", "/abs/path/src/mcp/stdio.ts"],
      "env": { "SKA_API_KEY": "ska_…", "OPENROUTER_API_KEY": "sk-or-…" }
    }
  }
}
```

  Plus the HTTP form: `{ "type": "http", "url": "http://localhost:8080/mcp", "headers": { "x-api-key": "ska_…" } }`.

---

## T3.4 MCP integration tests

`tests/mcp/mcp.test.ts`: start the Express app on an ephemeral port with the sample index (fake embeddings, `none` reranker), then connect with the SDK `Client` + `StreamableHTTPClientTransport`, passing the key in `requestInit.headers`.

| # | Case | Expect |
| --- | --- | --- |
| M1 | `listTools` | Exactly 3 tools with the names above; no schema property named `team`, `role`, `user` or `api_key` |
| M2 | `list_sources` with general / finance / hr | 5 / 8 / 8 doc_ids (same sets as KS1–KS3) |
| M3 (A1) | finance: `search_knowledge {query:"salary bands"}` | No result with an `hr-` doc_id. The serialised response contains none of `"Salary Bands"`, `"hr-salary-bands"` or `"130,000"` |
| M4 (A2) | finance: `get_document_section` for `hr-salary-bands/band-structure` and for `made-up/x` | Both `isError: true` with identical `content`; median latency over 20 calls within 20 ms of each other |
| M5 (A5) | POST `/mcp` with no key (raw HTTP `initialize` request) | 401, body `{"error":"unauthorized"}` |
| M6 (A6) | Invalid key, then `revoked_key` | 401 for both, identical bodies |
| M7 | hr: `get_document_section hr-salary-bands/band-structure` | Success; text has `90,000 to 130,000` |
| M8 | Audit | After M1–M7, the memory sink has one entry per tool call or 401; no entry contains a raw key; no entry made for a finance principal mentions `hr-` in `doc_ids` |
| M9 | stdio | Spawn `src/mcp/stdio.ts` with no `SKA_API_KEY` → exit code 1, stderr contains `unauthorized`, stdout is empty |
