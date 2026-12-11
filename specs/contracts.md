# Shared Contracts

These are the types, constants, error model and configuration that every task uses. The per-phase specs in [`tasks/`](tasks/) refer to these definitions and don't repeat them.
**Any change to this file is a spec change**: update the affected phase specs and tests in the same commit.

Related: [plan.md](plan.md) · [tasks.md](tasks.md)

---

## C1. Domain types (`src/domain/types.ts`)

```ts
/** Team of the caller. It comes ONLY from the API key record (S1). */
export type Team = "hr" | "finance" | "general";

/** Team tag on a document (front matter `team`). */
export type DocTeam = "hr" | "finance" | "all";

/** The authenticated caller. Built by the auth layer, never from user input. */
export interface Principal {
  keyId: string;   // the key record's `name`, e.g. "finance_key". Safe to log.
  team: Team;
}

/** Validated front matter plus file info. */
export interface DocMeta {
  docId: string;        // front matter `doc_id`, e.g. "hr-salary-bands"
  title: string;
  team: DocTeam;
  date: string;         // ISO date "YYYY-MM-DD"
  version: string;      // dotted numeric, e.g. "2.0", "3.1"
  status: string;       // e.g. "current", "superseded by version 2.0"
  sourcePath: string;   // path relative to DOCS_DIR, e.g. "hr_leave_policy_v2.md"
}

export interface SourceDoc extends DocMeta {
  body: string;         // Markdown with the front matter removed
  searchable: boolean;  // false for superseded versions (set by versioning, T1.2)
}

/** A retrievable unit: one section of one document. */
export interface Chunk {
  chunkId: string;          // `${docId}#${sectionId}`; unique in an index
  docId: string;
  title: string;
  team: DocTeam;
  date: string;
  version: string;
  chapter: string | null;   // "5. Remote and Hybrid Working" for handbook subsections, else null
  sectionId: string;        // slug (see C4)
  sectionTitle: string;     // heading text without the leading #'s, e.g. "5.3 Working from Another Location"
  text: string;             // context header + "\n\n" + rawText; this is what gets embedded and indexed
  rawText: string;          // the section body only; returned by get_document_section
  order: number;            // position of the section in its document, starting at 0
}

export interface ScoredChunk {
  chunk: Chunk;
  score: number;            // final ranking score: rerank score if available, else the RRF score
  scores: { dense?: number; bm25?: number; rrf: number; rerank?: number };
}

export interface SearchResult {
  chunks: ScoredChunk[];    // sorted by score, highest first; length ≤ topK
  rerankFallback: boolean;  // true if the reranker failed and RRF order was used
}

/** What get_document_section returns. */
export interface SectionView {
  doc_id: string; title: string; section_id: string; section_title: string;
  version: string; date: string; text: string;   // text = chunk.rawText
}

/** One entry of list_sources. */
export interface SourceView {
  doc_id: string; title: string; version: string; date: string;
  sections: { section_id: string; section_title: string }[];   // in document order
}

/** A citation as returned to API clients. */
export interface Citation {
  doc_id: string; title: string; section: string; section_id: string; version: string;
}

/** Result type for lookups that may be "not found" (S3). */
export type Lookup<T> = { ok: true; value: T } | { ok: false; error: "NOT_FOUND" };
```

Naming rule: **internal** types use camelCase. **Wire** types (`SectionView`, `SourceView`, `Citation`, API and MCP payloads, audit entries) use snake_case, because that is what clients see.

## C2. Constants (`src/domain/constants.ts`)

```ts
export const REFUSAL =
  "I don't know. I couldn't find an answer in the documents available to you.";
export const NOT_FOUND_MESSAGE = "No matching document or section was found.";
export const UNAUTHORIZED_BODY = { error: "unauthorized" } as const;

export const QUESTION_MAX_CHARS = 1000;
export const QUERY_LOG_MAX_CHARS = 500;
export const TOP_K_MIN = 1, TOP_K_MAX = 10;
export const RRF_K = 60;
export const CANDIDATES_PER_RETRIEVER = 20;   // dense top-N and BM25 top-N
export const RERANK_CANDIDATES = 20;          // fused top-N sent to the reranker
export const MAX_REWRITES = 1;
```

Rules:
- `REFUSAL` is the only text returned for "can't answer", whatever the reason (missing, restricted, off-topic, LLM parse failure). No code path may add to it or rephrase it (S4).
- `NOT_FOUND_MESSAGE` is the only text returned by tools for missing or restricted items (S3).

## C3. Access policy (`src/config/policy.ts`)

| Principal team | Allowed doc teams |
| --- | --- |
| `hr` | `hr`, `all` |
| `finance` | `finance`, `all` |
| `general` | `all` |
| anything else | none |

```ts
export function allowedDocTeams(team: Team | string): ReadonlySet<DocTeam>;
export function canSee(team: Team | string, docTeam: DocTeam): boolean;
```

This table lives only here, in code. Prompts never mention it.

## C4. Identifiers

- **Section id (slug):** lowercase the heading text. Replace each run of characters outside `[a-z0-9]` with `-`, then trim leading and trailing `-`.
  `"Band Structure"` → `band-structure` · `"5.3 Working from Another Location"` → `5-3-working-from-another-location` · `"Notes for Facilities Team"` → `notes-for-facilities-team`.
  If two sections in one doc produce the same slug, append `-2`, `-3`, and so on, in document order.
- **Chunk id:** `${docId}#${sectionId}`.
- **Request id:** a UUID v4 generated for each API request or MCP tool call. It is returned in the `X-Request-Id` header and as `request_id` in bodies.
- **API key format:** `ska_` + 32 random bytes encoded as base64url (43 characters). It is stored only as `sha256(key)` in hex.

## C5. Errors

| Situation | API (`POST /ask`) | MCP tool | Audit `outcome` |
| --- | --- | --- | --- |
| Missing, unknown or revoked key | 401 `{"error":"unauthorized"}` | HTTP 401 before MCP handling; stdio: the process refuses to start, or the tool returns `isError` with `"unauthorized"` | `unauthorized` |
| Body or argument validation fails | 400 `{"error":"bad_request","details":[…zod paths only…]}` | SDK schema error | `bad_request` |
| Section missing or restricted | n/a | `isError: true`, text = `NOT_FOUND_MESSAGE` | `not_found` |
| Search finds nothing visible | n/a | `isError: false`, text = `NOT_FOUND_MESSAGE`, `structuredContent: {results: []}` | `not_found` |
| Agent can't answer | 200 `{status:"refused", answer: REFUSAL, citations: []}` | n/a | `refused` |
| LLM or OpenRouter unavailable after retries | 503 `{"error":"service_unavailable"}` | n/a | `error` |
| Unexpected exception | 500 `{"error":"internal_error"}` | `isError: true`, `"internal error"` | `error` |
| Unknown route | 404 `{"error":"not_found"}` | n/a | not logged |

Error bodies never include stack traces, upstream messages, document ids, titles or text.

## C6. Audit entry (`src/audit/types.ts`)

```ts
export type Channel = "api" | "mcp-http" | "mcp-stdio";
export type Tool = "ask" | "search_knowledge" | "get_document_section" | "list_sources";
export type Outcome =
  | "answered" | "refused"            // ask
  | "ok" | "not_found"                // tools
  | "unauthorized" | "bad_request" | "error";

export interface AuditEntry {
  ts: string;                 // ISO 8601 UTC
  request_id: string;
  channel: Channel;
  tool: Tool | null;          // null if unauthorized before the tool was known (HTTP MCP)
  key_id: string | null;      // key record name; null if no valid key
  team: Team | null;
  query: string | null;       // the caller's own input: question / query / "doc_id#section_id"; trimmed, control chars removed, ≤ QUERY_LOG_MAX_CHARS; null if unauthorized
  outcome: Outcome;
  result_count: number;       // 0 if not applicable
  doc_ids: string[];          // docs the caller MAY see that were returned or cited; [] otherwise
  latency_ms: number;
  rerank_fallback?: boolean;
  rewrites?: number;          // ask only
  error_code?: string;        // short code, e.g. "llm_timeout"; never a message
}
```

Forbidden in audit entries: raw API keys, `Authorization`/`x-api-key` header values, chunk text, answers, document titles. `doc_ids` is filled only from results already filtered by the policy.

## C7. Configuration (`src/config/env.ts`)

Validated once at startup with zod. Invalid config → print the problem fields (never their values for `*_KEY`) and exit with code 1.

| Variable | Default | Notes |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | required | Never logged |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | |
| `APP_URL` | `http://localhost:8080` | Sent as `HTTP-Referer` |
| `APP_TITLE` | `Secure Knowledge Assistant` | Sent as `X-Title` |
| `LLM_MODEL` | `nvidia/nemotron-3.5-super-vl:free` | Any OpenRouter chat model |
| `LLM_GRADER_MODEL` | = `LLM_MODEL` | Used by route, grade and rewrite |
| `LLM_TEMPERATURE` | `0` | 0–2 |
| `LLM_TIMEOUT_MS` | `60000` | Per call |
| `LLM_MAX_RETRIES` | `3` | Network/429/5xx retries |
| `EMBEDDINGS_PROVIDER` | `openrouter` | `openrouter` \| `local` |
| `EMBEDDINGS_MODEL` | `nvidia/nemotron-3.5-embed-8b:free` | Local default: `Xenova/bge-small-en-v1.5` |
| `EMBEDDINGS_BATCH_SIZE` | `16` | 1–128 |
| `EMBEDDINGS_QUERY_PREFIX` | `""` | Prepended to queries before embedding |
| `EMBEDDINGS_DOC_PREFIX` | `""` | Prepended to chunk text before embedding |
| `RERANKER` | `openrouter` | `openrouter` \| `local` \| `llm` \| `none` |
| `RERANKER_MODEL` | `nvidia/nemotron-3.5-rerank-8b:free` | |
| `RELEVANCE_THRESHOLD` | `0.08` | Tuned in T1.9 for the default Nemotron reranker |
| `RETRIEVAL_TOP_K` | `5` | 1–10 |
| `CHUNK_STRATEGY` | `subsection` | `subsection` \| `chapter` |
| `DOCS_DIR` | `./sample_docs` | |
| `INDEX_PATH` | `./data/index.json` | |
| `API_KEYS_PATH` | `./config/api-keys.json` | |
| `AUDIT_LOG_PATH` | `./logs/audit.jsonl` | |
| `LOG_LEVEL` | `info` | pino level |
| `PORT` | `8080` | |
| `NOT_FOUND_MIN_LATENCY_MS` | `0` | If > 0, not-found tool results wait until this many ms have passed |
| `SKA_API_KEY` | none | stdio MCP only |

`env` is exported as a frozen object. Modules take config through their constructor or factory arguments, so tests can inject values instead of setting `process.env`.

## C8. Module boundaries

```
api, mcp ──► auth ──► (Principal)
api ──► agent ──► knowledge ──► retrieval ──► index-store
mcp ──────────────► knowledge
everything ──► audit, config, domain
```

- Only `knowledge` combines retrieval with the policy. `api`, `mcp` and `agent` never touch `retrieval` or `index-store` directly.
- `agent` never receives raw keys. It gets the `Principal` through LangGraph `config.configurable.principal`, and the principal never appears in a prompt.
