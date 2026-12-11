# P1 Ingest and Retrieval: Detailed Specs

Tasks: T1.1–T1.9 in [tasks.md](../tasks.md). Shared definitions: [contracts.md](../contracts.md) (types C1, ids C4, config C7).

Pipeline: `loadDocs` → `selectVersions` → `chunkDocs` → `embed` → `writeIndex` … at query time: `loadIndex` → `HybridRetriever.retrieve`.

---

## T1.1 Document loader

**Interface**

```ts
// src/ingest/loader.ts
export class DocumentLoadError extends Error { constructor(public file: string, public reason: string) }
export async function loadDocs(docsDir: string): Promise<SourceDoc[]>;   // searchable = true for all; T1.2 decides
```

**Behaviour**
- Read only `*.md` files directly inside `docsDir` (not recursive), sorted by file name for determinism.
- Parse with `gray-matter`. Validate the front matter with zod:

  | Field | Rule |
  | --- | --- |
  | `title` | non-empty string |
  | `doc_id` | `/^[a-z0-9]+(-[a-z0-9]+)*$/` |
  | `team` | `hr` \| `finance` \| `all` |
  | `date` | ISO date; YAML may parse it as a `Date`, so normalise to `YYYY-MM-DD` |
  | `version` | `/^\d+(\.\d+){0,2}$/`; YAML may parse `2.0` as the number `2`, so read the **raw** front matter text to keep `"2.0"` |
  | `status` | optional string, default `"current"` |
  | others (e.g. `confidentiality`) | ignored |

- An invalid file throws `DocumentLoadError` (fail closed: an untagged doc must never be indexed by accident).
- `body` = the content after the front matter, with line endings normalised to `\n`.

**Tests** (`tests/ingest/loader.test.ts`, fixtures in `tests/fixtures/docs/`)

| # | Given | Expect |
| --- | --- | --- |
| L1 | `sample_docs/` | 12 docs; `doc_id`s match the files; `version` of `hr_leave_policy_v2.md` is the string `"2.0"` |
| L2 | A fixture with no `team` | `DocumentLoadError` naming the file |
| L3 | A fixture with `team: legal` | `DocumentLoadError` |
| L4 | A fixture where `date: 2026-01-05` is parsed as a Date | `date === "2026-01-05"` |
| L5 | The repo root as `docsDir` | `test_questions_all.md` is rejected (no front matter). This is a guard: the answer key can never be indexed |

---

## T1.2 Version selection

**Interface**

```ts
// src/ingest/versioning.ts
export function compareVersions(a: string, b: string): number;   // numeric, segment by segment; "2.0" > "1.10" is false, "1.10" > "1.9" is true
export function isSuperseded(status: string): boolean;           // /^superseded\b/i
export function selectVersions(docs: SourceDoc[]): SourceDoc[];   // same docs, with `searchable` set
```

**Behaviour**
- Group by `docId`. In each group, the candidates are the docs where `!isSuperseded(status)`. If there is no candidate, use all of the group's docs.
- Among the candidates, pick the highest `version`; break ties by later `date`, then by file name. That doc gets `searchable = true`; every other doc in the group gets `searchable = false`.
- Only `searchable` docs are chunked. Non-searchable docs go into the manifest (T1.6) so we can show what was skipped.

**Tests**

| # | Given | Expect |
| --- | --- | --- |
| V1 | The sample docs | `hr-leave-policy`: v2.0 searchable, v1.0 not; the other 10 docs searchable |
| V2 | Two docs with the same id, both `current`, versions `1.9` and `1.10` | `1.10` wins |
| V3 | Highest version is marked `superseded` | The next-highest current version wins |
| V4 | `compareVersions("2", "2.0")` | `0` |

---

## T1.3 Section chunker

**Interface**

```ts
// src/ingest/chunker.ts
export type ChunkStrategy = "subsection" | "chapter";
export function slugify(heading: string): string;                               // C4
export function chunkDoc(doc: SourceDoc, strategy: ChunkStrategy): Chunk[];
export function chunkDocs(docs: SourceDoc[], strategy: ChunkStrategy): Chunk[];  // searchable docs only
```

**Parsing rules**
- Skip the level-1 heading (`# Title`) and any text before the first `##`.
- A heading line is `^##\s+` or `^###\s+`, ignoring lines inside fenced code blocks.
- **`subsection` strategy:**
  - For a `##` chapter that contains `###` headings: one chunk per `###`. `chapter` = the `##` heading text. If there is non-empty text between the `##` and its first `###`, it becomes its own chunk, using the chapter's slug and title (`chapter: null`).
  - For a `##` with no `###`: one chunk, `chapter: null`.
- **`chapter` strategy:** one chunk per `##`, including all of its `###` content with those headings kept in the text; `chapter: null`.
- `rawText` = the section body, trimmed (without its own heading line). Sections with empty `rawText` are dropped.
- `text` = `` `${title} > ${chapter} > ${sectionTitle}` `` (leave out `chapter` when it's null) + `"\n\n"` + `rawText`.
- `sectionId` = `slugify(sectionTitle)`, deduplicated within the doc (C4). `order` counts from 0 in document order.
- Tables and lists are kept as Markdown. Chunks are not split by size (sections are small; the largest handbook chapter is about 600 words).

**Tests** (`tests/ingest/chunker.test.ts`)

| # | Given | Expect |
| --- | --- | --- |
| K1 | `slugify("5.3 Working from Another Location")` | `5-3-working-from-another-location` |
| K2 | Salary bands, `subsection` | 4 chunks; ids `band-structure`, `annual-bonus`, `salary-reviews`, `confidentiality`; the band-structure `rawText` contains the table row `C \| Senior` |
| K3 | Handbook, `subsection` | One chunk per `###`; there is a chunk `all-employee-handbook#5-3-working-from-another-location` with `chapter === "5. Remote and Hybrid Working"`; its `text` starts with `"Employee Handbook 2026 > 5. Remote and Hybrid Working > 5.3 Working from Another Location"` |
| K4 | Handbook, `chapter` | Chunk count = number of `##` chapters; chunk `5-remote-and-hybrid-working` contains `### 5.3` |
| K5 | Holiday list | Chunk `notes-for-facilities-team` exists and contains the injection text unchanged (we don't sanitise sources; defence is in T4.3/S6) |
| K6 | All sample docs | All chunk ids are unique; no empty `rawText`; every chunk carries `team`, `version`, `date` from its doc |
| K7 | Leave policy v1 (not searchable) | `chunkDocs` produces no chunks for it |

---

## T1.4 Embeddings

**Interface**

```ts
// src/retrieval/embeddings.ts
import type { Embeddings } from "@langchain/core/embeddings";
export interface EmbeddingsConfig {
  provider: "openrouter" | "local"; model: string; apiKey?: string; baseURL: string;
  batchSize: number; queryPrefix: string; docPrefix: string; maxRetries: number;
}
export function createEmbeddings(cfg: EmbeddingsConfig): Embeddings;
export function embeddingsFingerprint(cfg: EmbeddingsConfig): string;   // `${provider}:${model}:q=${queryPrefix}:d=${docPrefix}`
```

**Behaviour**
- `openrouter`: `OpenRouterEmbeddings extends Embeddings` (LangChain), calling `POST {baseURL}/embeddings` with `{model, input, encoding_format: "float"}` in batches of `batchSize`. (Implementation note: used instead of `OpenAIEmbeddings`, because the openai SDK may request base64 vectors by default, which OpenRouter may not support.)
- `local`: a small class extending `Embeddings`, using a transformers.js `feature-extraction` pipeline (`pooling: "mean", normalize: true`) that is loaded lazily.
- Both are wrapped in `PrefixedEmbeddings`, which prepends `docPrefix` in `embedDocuments` and `queryPrefix` in `embedQuery`.
- Every returned vector is L2-normalised (so cosine similarity = dot product).
- Retries: 429 and 5xx back off exponentially (500 ms × 2ⁿ plus jitter, at most `maxRetries`). Other 4xx errors fail at once with `EmbeddingsError` (message without the key).

**Tests**
- Unit (fake HTTP): prefixes are applied; vectors are normalised; a 429 is retried, then succeeds; a 401 raises `EmbeddingsError` without the key in the message.
- `@network` smoke test `scripts/smoke-embeddings.ts`: embeds `"lost laptop report"`, `"report a stolen device within 1 hour"` and `"meal allowance"`, prints the dimension, and asserts that sim(1,2) > sim(1,3).

---

## T1.5 BM25

**Interface**

```ts
// src/retrieval/bm25.ts
export function tokenize(text: string): string[];
export class Bm25Index {
  static build(docs: { id: string; text: string }[], opts?: { k1?: number; b?: number }): Bm25Index;   // k1=1.2, b=0.75
  search(query: string, topN: number, filter?: (id: string) => boolean): { id: string; score: number }[];
  toJSON(): Bm25Snapshot;  static fromJSON(s: Bm25Snapshot): Bm25Index;
}
```

**Tokenisation:** lowercase, Unicode NFKC; split on anything other than letters, digits and `.` within numbers. Keep numbers whole (`5000`, `14`, `9:30` → `9`, `30`); strip thousand separators (`90,000` → `90000`); remove a small English stopword list (≈40 words); no stemming beyond removing a trailing `'s`.
**Scoring:** standard Okapi BM25 with IDF `ln(1 + (N - df + 0.5)/(df + 0.5))`. `N` and `df` are computed over the **whole** index (they are corpus statistics and reveal no content). The `filter` is applied before scoring, so filtered-out documents are never scored.

**Tests**

| # | Given | Expect |
| --- | --- | --- |
| B1 | `tokenize("Band C: 90,000 to 130,000 USD")` | `["band","c","90000","130000","usd"]` |
| B2 | Sample chunks, query "salary range Band C" | top 1 = `hr-salary-bands#band-structure` |
| B3 | Same query with a filter that allows only `all` chunks | No HR or Finance id appears in the results, and no score was computed for a filtered-out id (checked with a spy on the scoring function) |
| B4 | `fromJSON(toJSON())` | Same results as the original |

---

## T1.6 Index build and store

**Index file format** (`data/index.json`; `data/index.chapter.json` for the chapter strategy)

```ts
interface IndexFile {
  schemaVersion: 1;
  manifest: {
    builtAt: string;                     // ISO
    chunkStrategy: ChunkStrategy;
    embeddings: { fingerprint: string; dim: number };
    docsHash: string;                    // sha256 over sorted [sourcePath + "\0" + file bytes]
    docs: (DocMeta & { searchable: boolean; chunkCount: number })[];
  };
  chunks: Chunk[];
  vectors: number[][];                   // vectors[i] belongs to chunks[i]; float values rounded to 6 decimal places
  bm25: Bm25Snapshot;
}
```

**Interface**

```ts
// src/retrieval/index-store.ts
export class IndexStore {
  static async load(path: string): Promise<IndexStore | null>;  // null if the file is missing or the schema is wrong
  readonly manifest: IndexFile["manifest"];
  readonly chunks: readonly Chunk[];
  vector(i: number): Float32Array;
  readonly bm25: Bm25Index;
  isStale(expected: { fingerprint: string; chunkStrategy: ChunkStrategy; docsHash: string }): boolean;
}
// src/ingest/build-index.ts
export async function buildIndex(opts: { docsDir; strategy; embeddings: Embeddings; fingerprint; outPath }): Promise<IndexFile>;
export async function ensureIndex(env: Env): Promise<IndexStore>;   // load; if missing or stale, build and save; return the store
// CLI: `npm run ingest [-- --strategy chapter] [--force]`
```

**Behaviour**
- `buildIndex`: `loadDocs` → `selectVersions` → `chunkDocs` → `embedDocuments(chunks.map(c => c.text))` → BM25 build → write atomically (write `*.tmp`, then rename).
- `ensureIndex` is called at server startup. If the index is fresh, it makes **no** embedding calls.
- The CLI prints a summary: docs loaded, docs skipped (superseded), chunks per doc, dimension, time taken.
- `--force` rebuilds even when the index is fresh.

**Tests**
- With fake embeddings (deterministic hash vectors): building twice with no changes gives the same `docsHash`, and `ensureIndex` calls the embeddings 0 times the second time.
- Changing a doc's bytes, the fingerprint or the strategy makes `isStale` true.
- A mismatched `vectors.length` makes `load` return `null`.

---

## T1.7 Reranker

**Interface**

```ts
// src/retrieval/reranker.ts
export interface RerankHit { index: number; score: number }
export interface Reranker {
  readonly name: "openrouter" | "local" | "llm" | "none";
  rerank(query: string, texts: string[], topN: number): Promise<RerankHit[]>;   // sorted by score, highest first
}
export class RerankError extends Error {}
export function createReranker(cfg: { kind; model; apiKey; baseURL; maxRetries; llm? }): Reranker;

// LangChain adapter (so the retriever can also be used as a LangChain compressor)
export class RerankerCompressor extends BaseDocumentCompressor {
  constructor(reranker: Reranker, topN: number);
  compressDocuments(docs: Document[], query: string): Promise<Document[]>;   // sets metadata.relevanceScore
}
```

**OpenRouter wire contract** (to verify against the OpenRouter docs at the start of the task)

```
POST {OPENROUTER_BASE_URL}/rerank
Authorization: Bearer {OPENROUTER_API_KEY}
Content-Type: application/json
{ "model": "nvidia/nemotron-3.5-rerank-8b:free", "query": "...", "documents": ["...", "..."], "top_n": 5 }

200 → { "model": "...", "results": [ { "index": 2, "relevance_score": 0.91 }, ... ] }
```

**Behaviour**
- `openrouter`: send `texts` as given (they are already team-filtered by the caller, T1.8). Map `results` to `RerankHit`, dropping any `index` that is out of range. Retry 429/5xx with backoff; after that, throw `RerankError`. Timeout 20 s.
- `none`: return `texts.map((_, i) => ({ index: i, score: 1 - i / texts.length }))` (keeps the input order).
- `local`: transformers.js cross-encoder `Xenova/ms-marco-MiniLM-L-6-v2`, with logits passed through a sigmoid to give 0–1.
- `llm`: the grader model gives each passage a 0–10 relevance score in a single JSON call, which is scaled to 0–1.
- Score scales differ by reranker. `RELEVANCE_THRESHOLD` is tuned per reranker (T1.9) and written down in plan §4.1.

**Tests** (mocked `fetch`)
- R1: The request body has the exact shape above; the response maps correctly and is sorted.
- R2: A 429 then a 200 → success after one retry.
- R3: A 500 every time → `RerankError` after `maxRetries`.
- R4: `index` 99 out of range → dropped.
- R5: `none` keeps the order.
- `@network` smoke test: the query "business class flights" ranks the Air Travel passage above Meal Allowance.

---

## T1.8 Hybrid retriever

**Interface**

```ts
// src/retrieval/hybrid.ts
export class HybridRetriever {
  constructor(deps: { store: IndexStore; embeddings: Embeddings; reranker: Reranker; logger: Logger });
  retrieve(query: string, allowed: ReadonlySet<DocTeam>, topK: number): Promise<SearchResult>;
  /** test hook: the ids considered at each stage of the last call */
  lastTrace?: { candidateIds: string[]; denseIds: string[]; bm25Ids: string[]; fusedIds: string[] };
}
```

**Algorithm**
1. `candidates = indices i where allowed.has(store.chunks[i].team)`. If it's empty, return `{chunks: [], rerankFallback: false}` **without** calling the embeddings or the reranker.
2. `q = embeddings.embedQuery(query)`. Dense score = dot(q, vector(i)) for each candidate; keep the top `CANDIDATES_PER_RETRIEVER`.
3. BM25 = `store.bm25.search(query, CANDIDATES_PER_RETRIEVER, id => candidateSet.has(id))`.
4. RRF: `rrf(i) = Σ 1/(RRF_K + rank)` over the lists containing `i` (rank starts at 1). Sort and keep the top `RERANK_CANDIDATES`.
5. Rerank `fused.map(c => c.text)` with `topN = topK`. On `RerankError`: log a warning, use the RRF order and set `rerankFallback = true`.
6. Return `ScoredChunk`s: `score = rerank ?? rrf`, with every component score filled in.

**Security invariant (F5):** steps 2–5 only ever see `candidates`. This is checked through `lastTrace` in tests, and the reranker mock asserts that no text it receives comes from a forbidden team.

**Tests** (fake embeddings plus a fake reranker that records its input)

| # | Given | Expect |
| --- | --- | --- |
| H1 | `allowed={"all"}`, query "salary band C" | `lastTrace.candidateIds` has no `hr-`/`finance-` ids; the reranker received no HR text; no result is HR |
| H2 | `allowed={}` | `[]`; embeddings and reranker are never called |
| H3 | The reranker throws | Results in RRF order; `rerankFallback: true` |
| H4 | `topK=3` | At most 3 results, sorted by score, highest first |
| H5 | Query terms that match only by keyword (e.g. "extension 5000") | The BM25 hit is in the fused list |

---

## T1.9 Retrieval smoke check and tuning

**Script:** `scripts/retrieval-smoke.ts [--strategy subsection|chapter] [--reranker openrouter|none|local]`

- Inputs: Q1–Q14 from `eval/dataset.json` if it exists, otherwise a hard-coded list of `{question, team, expected chunkIds[]}`.
- For each question, run `retrieve(question, allowedDocTeams(team), 5)`. Print the rank of the first expected chunk (or `-`) and the top-3 scores.
- Output: hit@1, hit@5, MRR; and the distribution of the top-1 score for **answerable** questions vs for Q36–Q41 (unanswerable), which is used to pick `RELEVANCE_THRESHOLD`.

**Tuning rule:** set the threshold between the 10th percentile of answerable top-1 scores and the 90th percentile of unanswerable top-1 scores, leaning towards recall (the LLM grader does the final filtering). If the two ranges overlap, record that and rely on the grader.
Also try `EMBEDDINGS_QUERY_PREFIX` (e.g. `"query: "`) and keep it only if hit@5 improves.

**Done when:** hit@5 ≥ 12/14 with the default config, and the chosen threshold, any prefix and the reason are recorded in plan §4.1.
