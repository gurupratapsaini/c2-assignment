# P2 Access Control and Knowledge Service: Detailed Specs

Tasks: T2.1–T2.4 in [tasks.md](../tasks.md). Shared definitions: [contracts.md](../contracts.md) (C1 types, C2 constants, C3 policy, C6 audit).

This phase has the code that enforces rules S1, S2, S3, S5 and S7. All other layers rely on it.

---

## T2.1 AccessPolicy

**Interface:** exactly as in contracts C3.

```ts
// src/config/policy.ts
const TABLE: Readonly<Record<Team, readonly DocTeam[]>> = Object.freeze({
  hr: ["hr", "all"], finance: ["finance", "all"], general: ["all"],
});
export function allowedDocTeams(team: string): ReadonlySet<DocTeam>;   // unknown → empty set
export function canSee(team: string, docTeam: DocTeam): boolean;
```

**Rules**
- Fail closed: anything not in `TABLE` (including `""`, `"HR"` and `"all"` as a principal team) gets the empty set.
- Returned sets are frozen copies; callers can't change the table.

**Tests** (`tests/auth/policy.test.ts`): P1 hr → {hr, all}; P2 finance → {finance, all}; P3 general → {all}; P4 `"HR"`, `"all"`, `""` and `"admin"` → ∅; P5 `canSee("finance", "hr") === false`.

---

## T2.2 API key store

**Key file** (`config/api-keys.json`, committed; it contains hashes only)

```json
{
  "keys": [
    { "name": "hr_key",      "team": "hr",      "sha256": "<64 hex>", "active": true,  "created_at": "2026-12-08" },
    { "name": "finance_key", "team": "finance", "sha256": "<64 hex>", "active": true,  "created_at": "2026-12-08" },
    { "name": "general_key", "team": "general", "sha256": "<64 hex>", "active": true,  "created_at": "2026-12-08" },
    { "name": "revoked_key", "team": "finance", "sha256": "<64 hex>", "active": false, "created_at": "2026-12-08" }
  ]
}
```

**Interface**

```ts
// src/auth/api-keys.ts
export function hashKey(raw: string): string;                     // sha256 hex
export function generateKey(): string;                            // "ska_" + base64url(32 random bytes)
export class ApiKeyStore {
  static fromFile(path: string): ApiKeyStore;                     // validates with zod; duplicate name or hash → throw
  resolve(raw: string | undefined | null): Principal | null;
  /** re-reads the file if its mtime changed; called by resolve() at most once per second */
  private maybeReload(): void;
}
```

**Behaviour**
- `resolve`: return `null` for `undefined`, an empty string, a string that is not `/^ska_[A-Za-z0-9_-]{43}$/`, an unknown hash, an inactive record, or a team that isn't a known `Team`. Otherwise return `{ keyId: record.name, team: record.team }`.
- Lookup is `Map<sha256, record>`: the raw key is hashed once and never compared character by character, so timing doesn't depend on how much of the key is right.
- Hot reload: `maybeReload` stats the file at most once a second. If parsing fails, keep the last good state and log a warning. This lets revocation (`active: false`) take effect without a restart.
- The raw key is never stored, logged or included in errors.

**CLI** `scripts/create-key.ts`
```
npm run keys:create -- --name hr_key --team hr [--revoke] [--file config/api-keys.json]
```
- Create: generate a key, add `{name, team, sha256, active:true}`, write the file atomically, and print the raw key **once** to stdout. If `--env-file .env.keys` is given, also append `HR_KEY=ska_…` to it (`.env.keys` is gitignored; the eval reads it).
- `--revoke`: set `active:false` for `name`.
- `scripts/seed-keys.ts` creates the four keys above if they don't exist, and revokes `revoked_key` straight after creating it.

**Tests** (`tests/auth/api-keys.test.ts`)

| # | Given | Expect |
| --- | --- | --- |
| A1 | A valid hr key | `{keyId:"hr_key", team:"hr"}` |
| A2 | `undefined`, `""`, `"abc"`, a correctly formatted but unknown key | `null` |
| A3 | `revoked_key`'s raw key | `null` |
| A4 | The file changes to `active:false` for `hr_key`; wait > 1 s | `resolve` gives `null` |
| A5 | The file has a duplicate `name` | `fromFile` throws |
| A6 | `config/api-keys.json` in the repo | No string matching `/ska_[A-Za-z0-9_-]{43}/` |

---

## T2.3 Audit logger

**Interface**

```ts
// src/audit/audit-logger.ts
export interface AuditSink { write(line: string): void }          // file sink (append) and memory sink (tests)
export class AuditLogger {
  constructor(sink: AuditSink, clock?: () => Date);
  /** Start timing a call; returns a handle that finishes it. */
  begin(base: { request_id: string; channel: Channel; tool: Tool | null; principal: Principal | null; query: string | null }): AuditHandle;
}
export interface AuditHandle {
  end(result: { outcome: Outcome; result_count?: number; doc_ids?: string[]; rerank_fallback?: boolean; rewrites?: number; error_code?: string }): void;
}
export function sanitizeQuery(q: string | null): string | null;  // trim, remove control chars, cut to QUERY_LOG_MAX_CHARS
```

**Behaviour**
- Writes one JSON line per `end()` with exactly the C6 fields, in C6 order. `end()` called twice on one handle → the second call does nothing (so we can't double-log).
- `key_id`/`team` come from `principal` (or `null`). There is no parameter that accepts free text other than `query`, so chunk text can't get into the log through this API.
- `doc_ids` is de-duplicated and sorted. Callers must pass only ids from policy-filtered results (checked in the T2.4 and T6.5 tests).
- File sink: `fs.appendFileSync` to `AUDIT_LOG_PATH`, creating the directory if needed. A synchronous append keeps lines whole and in order; the volume is small.
- The audit log is separate from the pino app log. The pino app log also uses redaction paths: `req.headers.authorization`, `req.headers["x-api-key"]`, `*.apiKey`, `*.OPENROUTER_API_KEY`.

**Tests** (`tests/audit/audit-logger.test.ts`, memory sink)
- AL1: begin/end writes one line that parses as JSON with exactly the C6 keys; `latency_ms` ≥ 0.
- AL2: `principal = null` → `key_id: null, team: null`.
- AL3: `sanitizeQuery` removes `\u0000` and `\n`, and cuts a 2,000-character string to 500.
- AL4: `end` called twice → one line.
- AL5: A pino logger with a request whose header is `x-api-key: ska_…` → the output contains `[Redacted]` and not the key.

---

## T2.4 Knowledge service

The only place where retrieval and the access policy meet. MCP tools and the agent call only this.

**Interface**

```ts
// src/knowledge/knowledge-service.ts
export class KnowledgeService {
  constructor(deps: { store: IndexStore; retriever: HybridRetriever; minNotFoundLatencyMs?: number });
  search(p: Principal, query: string, opts?: { topK?: number }): Promise<SearchResult>;
  getSection(p: Principal, docId: string, sectionId: string): Promise<Lookup<SectionView>>;
  listSources(p: Principal): SourceView[];
}
export class InvalidInputError extends Error { constructor(public field: string) }
```

**Construction:** build per-team views once, when the service starts:

```ts
views: Record<Team, {
  sections: Map<string /* `${docId}#${sectionId}` */, SectionView>;
  sources: SourceView[];          // sorted by title
}>
```

Each view contains only chunks with `canSee(team, chunk.team)`. The index only has searchable (latest) versions, so superseded docs are never in a view.

**`search`**
- Validate: `query.trim()` is 1–`QUESTION_MAX_CHARS` characters, otherwise `InvalidInputError("query")`; `topK` is an integer from `TOP_K_MIN` to `TOP_K_MAX` (default `RETRIEVAL_TOP_K`).
- `retriever.retrieve(query, allowedDocTeams(p.team), topK)`.
- **Second check (defence in depth):** drop any result where `!canSee(p.team, chunk.team)`. If one is ever dropped, log an `error`-level "policy violation", because it means the retriever has a bug.

**`getSection`**
- Validate that both ids match `/^[a-z0-9]+(-[a-z0-9]+)*$/` and are ≤ 200 characters. An invalid format is treated as **not found** (not a validation error), so probing with odd ids looks the same as a miss.
- `views[p.team].sections.get(`${docId}#${sectionId}`)`: found → `{ok:true, value}`; else `{ok:false, error:"NOT_FOUND"}`.
- Missing and forbidden take **the same code path**: one Map lookup in the caller's own view. There is no global lookup followed by a permission check.
- If `minNotFoundLatencyMs > 0`, a NOT_FOUND result waits until at least that many ms have passed since the call started.

**`listSources`**: return `views[p.team].sources` (a deep copy).

**Tests** (`tests/knowledge/knowledge-service.test.ts`, using the real sample index built with fake embeddings and the `none` reranker)

| # | Given | Expect |
| --- | --- | --- |
| KS1 | `listSources(general)` | Exactly 5 doc_ids: `all-code-of-conduct`, `all-it-security-handbook`, `all-office-holiday-list`, `all-incident-runbook`, `all-employee-handbook` |
| KS2 | `listSources(finance)` | Those 5 plus the 3 `finance-*` docs; no `hr-*` id or HR title in `JSON.stringify(result)` |
| KS3 | `listSources(hr)` | 5 + 3 HR docs; `hr-leave-policy` appears **once**, with version `2.0` |
| KS4 | `getSection(finance, "hr-salary-bands", "band-structure")` vs `getSection(finance, "made-up-doc", "x")` | `toStrictEqual` each other: `{ok:false, error:"NOT_FOUND"}` |
| KS5 | `getSection(hr, "hr-salary-bands", "band-structure")` | ok; `text` contains `90,000 to 130,000` |
| KS6 | `getSection(general, "../etc", "x")` | NOT_FOUND (not a thrown error) |
| KS7 | `search(finance, "salary bands")` | No result with `team === "hr"` |
| KS8 | `search(p, "   ")` | `InvalidInputError("query")` |
| KS9 | `search(hr, "annual leave days")` | Every leave-policy result has version `2.0` |
| KS10 | Timing: 200 calls each of KS4's two lookups | Medians differ by < 1 ms (in-process) |
