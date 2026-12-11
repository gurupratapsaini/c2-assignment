# P5 API and Docker: Detailed Specs

Tasks: T5.1–T5.4 in [tasks.md](../tasks.md). Shared definitions: [contracts.md](../contracts.md) (C2, C5 errors, C6 audit, C7 config).

---

## T5.1 Express app

### Composition (`src/server.ts`)

```ts
export async function createApp(deps?: Partial<AppDeps>): Promise<{ app: Express; deps: AppDeps }>;
interface AppDeps { env; store: IndexStore; keys: ApiKeyStore; knowledge: KnowledgeService; agent; audit: AuditLogger; logger: Logger }
// main: createApp() → app.listen(env.PORT); graceful shutdown on SIGTERM/SIGINT (stop accepting, wait ≤ 10 s)
```

Startup order: `loadEnv` → `ensureIndex` → `ApiKeyStore.fromFile` → embeddings, reranker, retriever → `KnowledgeService` → `createLlms` → `buildAgent` → Express. Any failure → log it (secrets redacted) and exit with code 1. Tests inject fakes through `deps`.

### Middleware order

1. `x-powered-by` disabled; `express.json({ limit: "16kb" })`. Bad JSON → 400 `{"error":"bad_request"}`.
2. Request id: use the incoming `X-Request-Id` if it matches the UUID format, otherwise a new UUID. Set the response header.
3. pino-http app log with the redaction paths from T2.3. It logs method, path, status and latency, never bodies.
4. Routes.
5. 404 handler → `{"error":"not_found"}`.
6. Error handler → C5 mapping. It never sends `err.message` to clients.

### Auth middleware (`src/auth/middleware.ts`)

```ts
export function authMiddleware(keys: ApiKeyStore, audit: AuditLogger, channel: Channel, tool: Tool | null): RequestHandler;
```
- Key source: the `x-api-key` header; else `Authorization` matching `/^Bearer\s+(\S+)$/i`; else none.
- Failure → `401 UNAUTHORIZED_BODY` plus `WWW-Authenticate: ApiKey` and an audit entry (`outcome: "unauthorized"`, `principal: null`, `query: null`). The same body and headers for missing, malformed, unknown and revoked keys.
- Success → `req.principal`. Typed with `declare module "express-serve-static-core" { interface Request { principal?: Principal; requestId: string } }`.

### Routes

**`GET /health`**: no auth → `200 {"status":"ok","llm_model":"<LLM_MODEL>","index":{"chunks":N,"built_at":"…","strategy":"subsection"}}`. It doesn't list document names. (`llm_model` lets the eval check which model the server uses, T6.7.)

**`POST /ask`**: `authMiddleware(…, "api", "ask")`

Request body schema (zod, strict: unknown keys rejected):
```ts
{ question: z.string().trim().min(1).max(QUESTION_MAX_CHARS) }
```
A body that includes a `team` field is rejected with 400. This makes S1 visible to clients: a team can't be passed in, even by accident.

Flow:
1. `h = audit.begin({request_id, channel:"api", tool:"ask", principal, query: question})`.
2. `r = await runAgent(agent, principal, question, {requestId, signal})`. `signal` aborts if the client disconnects, or after 120 s.
3. `200 { status: r.status, answer: r.answer, citations: r.citations, request_id }`.
4. `h.end({outcome: r.status, result_count: r.citations.length, doc_ids: r.docIds, rewrites: r.rewrites, rerank_fallback: r.rerankFallback})`.

Errors:
- zod failure → 400 `{"error":"bad_request","details":[{"path":"question","code":"too_big"}]}` (only paths and codes; never the input echoed back); audit `bad_request`.
- `LlmUnavailableError` → 503 `{"error":"service_unavailable"}`; audit `error`, `error_code` = its code.
- Timeout → 503 with `error_code: "timeout"`.
- Anything else → 500 `{"error":"internal_error"}`; audit `error`.

Response contract (answered):
```json
{
  "status": "answered",
  "answer": "Business class is allowed for flights of 6 hours or longer, with written approval from a Vice President.",
  "citations": [
    { "doc_id": "finance-expense-policy", "title": "Travel and Expense Policy", "section": "Air Travel", "section_id": "air-travel", "version": "2.0" }
  ],
  "request_id": "6f1c…"
}
```

Response contract (refused): `{"status":"refused","answer":REFUSAL,"citations":[],"request_id":"…"}`. **This is byte-identical for every refusal reason**, apart from `request_id`.

**`POST /mcp`**: see P3, T3.2.

---

## T5.2 API tests

`tests/api/ask.test.ts`, with supertest on `createApp` (fake agent or fake LLM, sample index with fake embeddings).

| # | Request | Expect |
| --- | --- | --- |
| API1 (A5) | `POST /ask` with no key | 401 `{"error":"unauthorized"}`, `WWW-Authenticate` set |
| API2 (A6) | Invalid key; revoked key; `Bearer` with a revoked key | 401, bodies identical to API1 |
| API3 | Valid key, `{}` | 400 `bad_request`, `details[0].path === "question"` |
| API4 | Valid key, `{"question":"x","team":"hr"}` | 400 (unrecognised key) |
| API5 | Valid key, a 1,001-character question | 400 |
| API6 | Fake agent answers | 200, the answered shape, `X-Request-Id` header equals the body's `request_id` |
| API7 | Fake agent refuses | 200, `answer === REFUSAL`, `citations: []` |
| API8 | Two refusals for different reasons (route=other; nothing relevant) | Bodies equal except for `request_id` |
| API9 | Fake agent throws `LlmUnavailableError("llm_rate_limited")` | 503 `service_unavailable`; audit `error_code: "llm_rate_limited"` |
| API10 | `GET /health` with no key | 200; the body has no doc titles |
| API11 | Audit after API1–API9 | Exactly one line per request; no raw key anywhere in the file |
| API12 | Unknown route `GET /admin` | 404 `{"error":"not_found"}` |

---

## T5.3 Docker

**Dockerfile** (multi-stage)

```dockerfile
FROM node:20-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:20-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY sample_docs ./sample_docs
COPY data ./data
COPY config ./config
RUN mkdir -p logs && chown -R node:node /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s CMD node -e "fetch('http://localhost:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
```

`.dockerignore`: `node_modules`, `dist`, `.env`, `.env.keys`, `logs`, `.git`, `tests`, `eval`, `specs`, `test_questions_all.md`, `*.docx`.
The answer key is excluded from the image, so it can't be indexed even by mistake.

**docker-compose.yml**

```yaml
services:
  app:
    build: .
    image: secure-knowledge-assistant:latest
    env_file: .env
    ports: ["8080:8080"]
    volumes:
      - ./logs:/app/logs
      - ./config:/app/config:ro
      - ./data:/app/data          # lets a rebuilt index persist
    restart: unless-stopped
```

**Behaviour:** on start, `ensureIndex` uses the committed `data/index.json`. It re-embeds only if `DOCS_DIR`, the model or the strategy changed.

**Done when** (a manual check, recorded in the README):
```
cp .env.example .env   # set OPENROUTER_API_KEY
docker compose up --build -d
curl -s localhost:8080/health
curl -s -X POST localhost:8080/ask -H "x-api-key: $GENERAL_KEY" -H 'content-type: application/json' -d '{"question":"What are the office hours?"}'
```
→ the answer contains `9:30` and `18:00` and cites `all-office-holiday-list#office-hours` (or handbook 3.2).

---

## T5.4 Prebuilt index

- Run `npm run ingest` and `npm run ingest -- --strategy chapter` with the default OpenRouter embeddings. Commit `data/index.json` and `data/index.chapter.json`.
- The README notes that changing `EMBEDDINGS_MODEL` or the prefixes triggers a rebuild on the next start.
- A test checks that the committed index's `manifest.docsHash` matches the current `sample_docs/`. This catches a stale committed index.
