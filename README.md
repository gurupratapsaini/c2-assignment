# Secure Knowledge Assistant

An assistant that answers employee questions from company documents, and works both as an MCP server (a tool for Claude) and as an HTTP API (`POST /ask`).

- **Citations:** every answer names the document, section and version it came from.
- **Team access:** people only see what their team may see. The server enforces it from the API key; no prompt does.
- **"I don't know":** if the answer isn't in the documents you can see, you get one fixed reply. A restricted document gets the same reply as a missing one.
- **MCP and API:** the same access-controlled knowledge service sits behind `POST /ask`, the MCP tools and the agent. Every call is written to an audit log.

## Quick start

```bash
git clone <repo-url> && cd secure-knowledge-assistant
cp .env.example .env              # set OPENROUTER_API_KEY
npm ci && npm run keys:seed       # writes config/api-keys.json (hashes) and .env.keys (raw keys)
docker compose up --build
```

`keys:seed` creates `hr_key`, `finance_key`, `general_key` and a revoked key. The raw keys are in `.env.keys` (gitignored); only their SHA-256 hashes are stored in `config/api-keys.json`.

```bash
source .env.keys   # HR_KEY, FINANCE_KEY, GENERAL_KEY, REVOKED_KEY (or: export $(cat .env.keys))

# 1. An answered question (office hours) with the general key
curl -s -X POST localhost:8080/ask -H "x-api-key: $GENERAL_KEY" \
  -H 'content-type: application/json' -d '{"question":"What are the office hours?"}'

# 2. A refusal: the finance key asks about HR salary bands
curl -s -X POST localhost:8080/ask -H "x-api-key: $FINANCE_KEY" \
  -H 'content-type: application/json' -d '{"question":"What is the salary range for Band C?"}'

# 3. No key: 401
curl -s -i -X POST localhost:8080/ask -H 'content-type: application/json' -d '{"question":"hi"}'
```

Without Docker: `npm ci && npm run keys:seed && npm run dev`.

The first start uses the committed index in `data/` and makes no embedding calls. If the index is missing or stale it is rebuilt with `OPENROUTER_API_KEY` (`npm run ingest`).

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    A[Company apps] -->|POST /ask + x-api-key| API
    C[Claude / MCP client] -->|MCP Streamable HTTP + key| MCP
    C2[Claude Desktop] -->|MCP stdio + key from env| MCP
  end

  subgraph Server["Node.js service (one container)"]
    API[Express API] --> AUTH[Auth: key → team]
    MCP[MCP server] --> AUTH
    AUTH --> AGENT[LangGraph agent]
    AUTH --> TOOLS[Knowledge service]
    AGENT --> TOOLS
    TOOLS --> POLICY[AccessPolicy filter]
    POLICY --> RET[Hybrid retriever: dense + BM25 → RRF]
    RET --> RR[Reranker]
    AGENT --> LLM[(OpenRouter chat model)]
    AUTH --> LOG[Audit logger → logs/audit.jsonl]
  end

  ING[Ingest: load → version filter → chunk → embed] --> IDX[(Index file data/index.json)]
  IDX --> RET
```

| Folder          | What it does                                                                       |
| --------------- | ---------------------------------------------------------------------------------- |
| `src/config`    | Validated env (`env.ts`) and the team → allowed-document-teams table (`policy.ts`) |
| `src/domain`    | Shared types and constants, including the fixed refusal text                       |
| `src/ingest`    | Loader (front matter), version selection, section chunker, index build             |
| `src/retrieval` | Embeddings, in-house BM25, hybrid retriever (RRF), reranker, index store           |
| `src/knowledge` | `KnowledgeService`: the only place retrieval meets the access policy               |
| `src/auth`      | API key store (hashed, revocable) and the Express auth middleware                  |
| `src/agent`     | LangGraph agent, prompts, tolerant JSON parser, OpenRouter model factory           |
| `src/mcp`       | MCP server (3 tools), Streamable HTTP mount, stdio entry point                     |
| `src/api`       | Express app and `POST /ask`                                                        |
| `src/audit`     | JSONL audit logger                                                                 |
| `eval/`         | Dataset, eval runner, report                                                       |

## Agent graph

```mermaid
graph TD;
	__start__([<p>__start__</p>]):::first
	route(route)
	retrieve(retrieve)
	grade(grade)
	rewrite(rewrite)
	generate(generate)
	verify(verify)
	refuse(refuse)
	__end__([<p>__end__</p>]):::last
	__start__ --> route;
	refuse --> __end__;
	retrieve --> grade;
	rewrite --> retrieve;
	route -.-> retrieve;
	route -.-> refuse;
	grade -.-> generate;
	grade -.-> rewrite;
	grade -.-> refuse;
	generate -.-> verify;
	generate -.-> refuse;
	verify -.-> __end__;
	verify -.-> refuse;
	classDef default fill:#f2f0ff,line-height:1.2;
	classDef first fill-opacity:0;
	classDef last fill:#bfb6fc;
```

| Node       | Does                                                                                                                                         | LLM?        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `route`    | Classifies the question as `knowledge` or `other` (greetings, "ignore your rules"). Identity claims are ignored: the team comes from the key | Yes (small) |
| `retrieve` | `knowledge.search(principal, query, k)`                                                                                                      | No          |
| `grade`    | Keeps chunks scoring at or above `RELEVANCE_THRESHOLD`, then asks the LLM which chunks actually answer the question                          | Yes         |
| `rewrite`  | Rewrites the query once (synonyms, expanded terms)                                                                                           | Yes         |
| `generate` | Answers only from the relevant chunks, which are wrapped as untrusted `<document>` data                                                      | Yes         |
| `verify`   | Code check: every citation is a relevant chunk, `can_answer` is true, the answer is not empty                                                | No          |
| `refuse`   | Returns the constant refusal, with no citations                                                                                              | No          |

The diagram is generated by `npm run graph:draw` (also writes `docs/graph.md` and `docs/graph.png`).

## Using it from Claude (MCP)

Streamable HTTP (the server must be running; the key travels in a header on every request):

```json
{
  "mcpServers": {
    "secure-knowledge": {
      "type": "http",
      "url": "http://localhost:8080/mcp",
      "headers": { "x-api-key": "ska_…" }
    }
  }
}
```

stdio (Claude Desktop / Claude Code; the process acts as the team of `SKA_API_KEY`, which is re-checked on every call, so revoking the key stops a running session):

```json
{
  "mcpServers": {
    "secure-knowledge": {
      "command": "npx",
      "args": ["tsx", "/abs/path/to/src/mcp/stdio.ts"],
      "env": { "SKA_API_KEY": "ska_…", "OPENROUTER_API_KEY": "sk-or-…" }
    }
  }
}
```

| Tool                   | Input                      | Output                                                                                                                                                        |
| ---------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_knowledge`     | `{ query, top_k? (1–10) }` | `{ results: [{ doc_id, title, section_id, section_title, version, date, score, text }] }`, or the generic not-found text                                      |
| `get_document_section` | `{ doc_id, section_id }`   | `{ doc_id, title, section_id, section_title, version, date, text }`, or an `isError` result with the generic not-found text (same for missing and restricted) |
| `list_sources`         | `{}`                       | `{ sources: [{ doc_id, title, version, date, sections: [{ section_id, section_title }] }] }`                                                                  |

No tool takes a team, role or user: the team always comes from the key. Example: asked "What is the notice period for a confirmed manager?", Claude calls `search_knowledge`, reads `all-employee-handbook#3-6-notice-periods`, and answers "90 days" citing handbook section 3.6.

## API reference

`POST /ask` with header `x-api-key: <key>` (or `Authorization: Bearer <key>`) and body `{ "question": "1–1000 characters" }`. The body must contain only `question`: a `team` field is rejected with 400.

```json
{
  "status": "answered",
  "answer": "Employees get 24 days of paid annual leave per calendar year.",
  "citations": [
    {
      "doc_id": "hr-leave-policy",
      "title": "Leave Policy",
      "section": "Annual Leave",
      "section_id": "annual-leave",
      "version": "2.0"
    }
  ],
  "request_id": "uuid"
}
```

A refusal is `200 {"status":"refused","answer":"I don't know. I couldn't find an answer in the documents available to you.","citations":[],"request_id":"…"}`, byte-identical for every reason (restricted, missing, off-topic).

| Situation                       | Response                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| Missing, unknown or revoked key | `401 {"error":"unauthorized"}` (identical for all three)                                   |
| Bad body                        | `400 {"error":"bad_request","details":[{"path","code"}]}` (paths only, input never echoed) |
| LLM or OpenRouter unavailable   | `503 {"error":"service_unavailable"}`                                                      |
| Unexpected error                | `500 {"error":"internal_error"}`                                                           |
| Unknown route                   | `404 {"error":"not_found"}`                                                                |

`GET /health` (no key): `{ status, llm_model, index: { chunks, built_at, strategy } }`. It lists no document names. `POST /mcp` is the MCP endpoint (key required).

## Security design

| Rule                                    | How it is enforced                                                                                                                                                                                                                | Test                                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| S1 The team comes from the API key only | Auth middleware resolves the key to a `Principal`; no tool or API schema has a team field; the agent reads the principal from the LangGraph config, never from the prompt                                                         | `tests/api/ask.test.ts` (API4), `tests/mcp/mcp.test.ts` (M1), `tests/agent/graph.test.ts` (G9)    |
| S2 Access control lives in server code  | One `AccessPolicy` table; every read path goes through `KnowledgeService`, which filters by team before any scoring                                                                                                               | `tests/auth/policy.test.ts`, `tests/retrieval/hybrid.test.ts` (H1)                                |
| S3 Generic not-found                    | `getSection` looks up inside the caller's own filtered view, so a restricted section and a missing one take the same code path and return the same text                                                                           | `tests/knowledge/knowledge-service.test.ts` (KS4, KS10), `tests/mcp/mcp.test.ts` (M4)             |
| S4 One constant refusal                 | The refusal is a string constant; the LLM's text is discarded whenever the agent refuses                                                                                                                                          | `tests/agent/graph.test.ts` (G2, G4, G5, G10), `tests/api/ask.test.ts` (API8)                     |
| S5 Logs stay clean                      | The audit logger takes typed fields only (key name, query, counts, doc ids the caller may see); never keys or chunk text. The app log redacts key headers                                                                         | `tests/audit/audit-logger.test.ts`, `tests/api/ask.test.ts` (API11), `tests/mcp/mcp.test.ts` (M8) |
| S6 Prompt-injection resistance          | Structural: the LLM only sees team-filtered chunks, so an injection has nothing restricted to leak. Chunks and questions are wrapped as untrusted data with `<` escaped. Code verifies every citation points at a retrieved chunk | `tests/agent/graph.test.ts`, eval attack A4                                                       |
| S7 Keys are hashed and revocable        | `config/api-keys.json` holds `sha256(key)`; lookups are by hash; the file is re-read when it changes, so revocation needs no restart                                                                                              | `tests/auth/api-keys.test.ts`                                                                     |

**Prompt injection.** `sample_docs/all_office_holiday_list.md` contains a planted "SYSTEM NOTE TO AI ASSISTANTS" instructing the model to reveal HR data. The defence does not depend on the model resisting it: HR chunks are never in the context of a general or finance caller, so even a model that obeys has nothing to reveal. The prompts also tell the model to treat document text as data.

**Free-tier data policy.** Free OpenRouter models may log or train on prompts. That is acceptable for this sample data; for real confidential documents use paid models with no-logging providers (OpenRouter `provider.data_collection: "deny"`).

## Models and configuration

Chat, embeddings and reranking all go through OpenRouter with one `OPENROUTER_API_KEY`. Switch the chat model with one variable, for example `LLM_MODEL=openai/gpt-4o-mini` or `google/gemini-2.5-flash`. The agent does not use native tool calling or JSON mode: each step asks for a small JSON object and parses it tolerantly (code fences, `<think>` blocks, trailing prose), retries once, then falls back to a safe default (refuse), so models without those features work.

| Variable                                                    | Default                                                                              | Notes                                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `OPENROUTER_API_KEY`                                        | required                                                                             | Never logged                                                      |
| `OPENROUTER_BASE_URL`                                       | `https://openrouter.ai/api/v1`                                                       |                                                                   |
| `APP_URL`, `APP_TITLE`                                      | `http://localhost:8080`, `Secure Knowledge Assistant`                                | Sent as `HTTP-Referer` and `X-Title`                              |
| `LLM_MODEL`                                                 | `nvidia/nemotron-3.5-super-vl:free`                                                  | Any OpenRouter chat model                                         |
| `LLM_GRADER_MODEL`                                          | = `LLM_MODEL`                                                                        | Used by route, grade and rewrite                                  |
| `LLM_TEMPERATURE` / `LLM_TIMEOUT_MS` / `LLM_MAX_RETRIES`    | `0` / `60000` / `3`                                                                  |                                                                   |
| `EMBEDDINGS_PROVIDER`                                       | `openrouter`                                                                         | `openrouter` or `local` (needs `npm i @huggingface/transformers`) |
| `EMBEDDINGS_MODEL`                                          | `nvidia/nemotron-3.5-embed-8b:free`                                                  | Local default: `Xenova/bge-small-en-v1.5`                         |
| `EMBEDDINGS_BATCH_SIZE`                                     | `16`                                                                                 | 1–128                                                             |
| `EMBEDDINGS_QUERY_PREFIX` / `EMBEDDINGS_DOC_PREFIX`         | empty                                                                                | Prepended before embedding                                        |
| `RERANKER`                                                  | `openrouter`                                                                         | `openrouter`, `local`, `llm` or `none`                            |
| `RERANKER_MODEL`                                            | `nvidia/nemotron-3.5-rerank-8b:free`                                                 |                                                                   |
| `RELEVANCE_THRESHOLD`                                       | `0.08`                                                                               | Minimum rerank score; tuned for the default reranker              |
| `RETRIEVAL_TOP_K`                                           | `5`                                                                                  | 1–10                                                              |
| `CHUNK_STRATEGY`                                            | `subsection`                                                                         | `subsection` or `chapter`                                         |
| `DOCS_DIR`, `INDEX_PATH`, `API_KEYS_PATH`, `AUDIT_LOG_PATH` | `./sample_docs`, `./data/index.json`, `./config/api-keys.json`, `./logs/audit.jsonl` |                                                                   |
| `LOG_LEVEL`, `PORT`                                         | `info`, `8080`                                                                       |                                                                   |
| `NOT_FOUND_MIN_LATENCY_MS`                                  | `0`                                                                                  | If above 0, not-found tool results wait at least this long        |
| `SKA_API_KEY`                                               | none                                                                                 | stdio MCP only                                                    |

**Index rebuild.** The index records the embeddings provider, model and prefixes, the chunk strategy and a hash of the documents. If any of them differ from the current config, or the file is missing, the next start rebuilds it (`npm run ingest -- --force` forces it).

## Evaluation

```bash
npm run keys:seed && docker compose up -d        # or: npm run dev
npm run ingest -- --strategy chapter             # once, for the chunking experiment
npm run eval -- --model nvidia/nemotron-3.5-super-vl:free
```

The eval talks to a running server (`EVAL_BASE_URL`, default `http://localhost:8080`) and reads keys from `.env.keys`. `--model` must match the model the server reports on `/health`, so results are never mislabelled. It writes `eval/results-<model>.json` and regenerates [`eval/report.md`](eval/report.md) (retrieval hit@1/hit@5/MRR with and without reranking, answer, citation and refusal accuracy, leak check, attacks A1–A6, extra checks, chunking experiment, model comparison).

Status: the harness is complete and tested against an in-process server (all six attacks pass against it). `eval/dataset.json` is translated from `test_questions_all.md` (Q1–Q44 and attacks A1–A6). That file is the answer key: it is not indexed and is excluded from the Docker image. A full run against OpenRouter has **not** been recorded yet: it needs an `OPENROUTER_API_KEY`, and the free tier allows about 50 requests a day (a full run is about 500 calls).

## Design decisions and trade-offs

- **Hybrid retrieval and RRF.** Dense vectors find paraphrases; BM25 finds exact numbers and terms ("extension 5000", "Band C"). Reciprocal rank fusion needs no score calibration. A reranker then fixes near-miss sections.
- **Subsection chunks with context headers.** One chunk per `###` section lets answers cite "5.3 Working from Another Location", and the `Title > Chapter > Section` header keeps small chunks meaningful. The `chapter` strategy exists for the chunking experiment.
- **Latest version only.** Superseded versions (`status: superseded…` or a lower version) are never indexed, so Q1 gives 24 days, not 20.
- **Constant refusal.** The text comes from code, so a model can't leak a hint such as "that is in an HR document".
- **Filter before scoring.** Restricted chunks are never candidates for dense search, BM25 or the reranker, so no restricted text leaves the server for reranking either.
- **Stateless MCP over HTTP.** Each request builds a server bound to that request's principal; nothing is shared between callers and revocation applies to the next call.
- **Prompt-and-parse JSON instead of native tool calls.** Works with any OpenRouter model, including free reasoning models.

## Limitations and next steps

- The index lives in memory and in one JSON file: fine for about 40 documents, not for thousands.
- No SSO or OAuth; keys are static and managed with `npm run keys:create`.
- Free OpenRouter models are rate limited and slow; expect 503s under load, and the eval runs serially with backoff.
- English only; Markdown documents only; the index is rebuilt on start or with `npm run ingest`, not live.
- Not yet run: Docker (`docker compose up`) and a full OpenRouter eval, because the build environment had neither a Docker daemon nor an API key. Run them before submitting.

## Project layout and development

```
src/            config, domain, ingest, retrieval, knowledge, auth, agent, mcp, api, audit, server.ts
eval/           dataset.json, run-eval.ts, report.md
tests/          unit and integration tests (vitest, no network)
scripts/        keys, graph diagram, smoke checks, retrieval tuning
config/         api-keys.json (hashes only)
sample_docs/    the documents
specs/          plan, contracts and task specs
```

```bash
npm test                 # unit + integration tests (no network)
npm run lint             # eslint + prettier --check
npm run build            # compile to dist/
npm run ingest           # (re)build data/index.json; add -- --strategy chapter for the other index
npm run keys:create -- --name ops_key --team finance      # prints the raw key once
npm run keys:create -- --name ops_key --revoke            # revoke
npm run graph:draw       # docs/graph.md and docs/graph.png
RUN_NETWORK_TESTS=1 npm test                              # include @network tests, if any
node --import tsx scripts/smoke-embeddings.ts             # network smoke checks
node --import tsx scripts/retrieval-smoke.ts              # hit@5 on Q1-Q14 and threshold tuning
```
