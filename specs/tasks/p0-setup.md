# P0 Setup: Detailed Specs

Tasks: T0.1–T0.3 in [tasks.md](../tasks.md). Shared definitions: [contracts.md](../contracts.md).

---

## T0.1 Project scaffold

**Goal:** a TypeScript project that builds, lints and tests.

**Contract**

- `package.json`
  - `"type": "module"`, `"engines": { "node": ">=20" }`
  - Scripts:

    | Script | Command | Purpose |
    | --- | --- | --- |
    | `dev` | `tsx watch src/server.ts` | API + MCP over HTTP with reload |
    | `build` | `tsc -p tsconfig.build.json` | Output to `dist/` |
    | `start` | `node dist/server.js` | Production entry point |
    | `test` | `vitest run` | Unit + integration tests (no network) |
    | `test:watch` | `vitest` | |
    | `lint` | `eslint . && prettier --check .` | |
    | `ingest` | `tsx src/ingest/build-index.ts` | T1.6 |
    | `keys:create` | `tsx scripts/create-key.ts` | T2.2 |
    | `keys:seed` | `tsx scripts/seed-keys.ts` | T2.2: creates hr/finance/general/revoked keys |
    | `mcp:stdio` | `tsx src/mcp/stdio.ts` | T3.3 |
    | `eval` | `tsx eval/run-eval.ts` | T6.7 |
    | `graph:draw` | `tsx scripts/draw-graph.ts` | T4.5 |

- `tsconfig.json`: `strict: true`, `target: ES2022`, `module: NodeNext`, `moduleResolution: NodeNext`, `noUncheckedIndexedAccess: true`, `resolveJsonModule: true`. `tsconfig.build.json` includes `src/` only.
- `vitest.config.ts`: `environment: node`; tests in `tests/**/*.test.ts`; tests tagged `@network` are excluded unless `RUN_NETWORK_TESTS=1`.
- `.gitignore`: `node_modules/`, `dist/`, `.env`, `.env.keys`, `logs/`, `coverage/`. (`data/index*.json` **is** committed, per T5.4.)
- Folders created with `.gitkeep`: `src/`, `tests/`, `scripts/`, `eval/`, `docs/`, `data/`, `config/`, `logs/` (logs is gitignored apart from `.gitkeep`).

**Done when**
- `npm run build`, `npm run lint` and `npm test` all exit 0 (with one placeholder test).

---

## T0.2 Env config

**Goal:** one validated, typed config object (contracts C7).

**Interface**

```ts
// src/config/env.ts
export const EnvSchema: z.ZodObject<…>;       // every variable in C7, with defaults and coercion
export type Env = z.infer<typeof EnvSchema>;
export function loadEnv(source?: Record<string, string | undefined>): Env;   // default: process.env
export const env: Readonly<Env>;              // loadEnv() run lazily, the first time it is accessed
```

**Behaviour**
- Load `.env` with `dotenv` when the file exists; real environment variables win.
- Coerce numbers (`PORT`, `RETRIEVAL_TOP_K`, …) and validate their ranges (C7).
- Enums are strict: `RERANKER`, `EMBEDDINGS_PROVIDER`, `CHUNK_STRATEGY`.
- `LLM_GRADER_MODEL` defaults to the resolved `LLM_MODEL`.
- Model-specific default: if `EMBEDDINGS_PROVIDER=local` and `EMBEDDINGS_MODEL` is unset, use `Xenova/bge-small-en-v1.5`.
- On failure, throw `ConfigError` listing field names and reasons. Values are never included.
- `.env.example` lists every variable with its default and a one-line comment; `OPENROUTER_API_KEY=` is blank.

**Tests** (`tests/config/env.test.ts`)

| # | Given | Expect |
| --- | --- | --- |
| E1 | Only `OPENROUTER_API_KEY` set | All C7 defaults; `LLM_GRADER_MODEL === LLM_MODEL` |
| E2 | `RERANKER=foo` | `ConfigError` mentioning `RERANKER` |
| E3 | `OPENROUTER_API_KEY` missing | `ConfigError` mentioning `OPENROUTER_API_KEY` |
| E4 | `RETRIEVAL_TOP_K=11` | `ConfigError` |
| E5 | `OPENROUTER_API_KEY=sk-or-secret`, `RERANKER=bad` | The error message does not contain `sk-or-secret` |
| E6 | `EMBEDDINGS_PROVIDER=local`, no model | `EMBEDDINGS_MODEL === "Xenova/bge-small-en-v1.5"` |

---

## T0.3 Install dependencies

**Runtime:** `@langchain/core`, `langchain`, `@langchain/openai`, `@langchain/langgraph`, `@modelcontextprotocol/sdk`, `express`, `zod`, `gray-matter`, `pino`, `dotenv`, `semver` (version comparison; or a small custom comparator).
**Optional runtime (local fallbacks only):** `@huggingface/transformers`, loaded with a dynamic `import()` only when `EMBEDDINGS_PROVIDER=local` or `RERANKER=local`, so the default install doesn't need it to work.
**Dev:** `typescript`, `tsx`, `vitest`, `supertest`, `@types/express`, `@types/supertest`, `@types/node`, `eslint`, `typescript-eslint`, `prettier`.

BM25 is written in-house (T1.5), so there is no BM25 dependency.

**Done when:** `package-lock.json` is committed, `npm ci && npm run build` passes, and `npm ls @langchain/core` shows a single version (no duplicate cores, which break LangChain `instanceof` checks).
