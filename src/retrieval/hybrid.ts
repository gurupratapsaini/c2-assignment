import type { Embeddings } from "@langchain/core/embeddings";
import type { Logger } from "pino";
import { CANDIDATES_PER_RETRIEVER, RERANK_CANDIDATES, RRF_K } from "../domain/constants.js";
import type { DocTeam, ScoredChunk, SearchResult } from "../domain/types.js";
import type { IndexStore } from "./index-store.js";
import type { Reranker } from "./reranker.js";

export interface RetrievalTrace {
  candidateIds: string[];
  denseIds: string[];
  bm25Ids: string[];
  fusedIds: string[];
}

function dot(a: Float32Array, b: ArrayLike<number>): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += (a[i] as number) * (b[i] as number);
  return s;
}

export class HybridRetriever {
  /** Test hook: the ids considered at each stage of the last call. */
  lastTrace?: RetrievalTrace;

  constructor(
    private readonly deps: {
      store: IndexStore;
      embeddings: Embeddings;
      reranker: Reranker;
      logger: Logger;
    },
  ) {}

  async retrieve(
    query: string,
    allowed: ReadonlySet<DocTeam>,
    topK: number,
  ): Promise<SearchResult> {
    const { store, embeddings, reranker, logger } = this.deps;

    // 1. Filter by team first: everything below only ever sees `candidates`.
    const candidates: number[] = [];
    for (let i = 0; i < store.chunks.length; i++) {
      if (allowed.has((store.chunks[i] as { team: DocTeam }).team)) candidates.push(i);
    }
    const candidateIds = candidates.map((i) => store.chunks[i]!.chunkId);
    this.lastTrace = { candidateIds, denseIds: [], bm25Ids: [], fusedIds: [] };
    if (candidates.length === 0) return { chunks: [], rerankFallback: false };
    const candidateSet = new Set(candidateIds);

    // 2. Dense top-N over candidates (vectors are normalised: cosine = dot product).
    const q = await embeddings.embedQuery(query);
    const dense = candidates
      .map((i) => ({ i, score: dot(store.vector(i), q) }))
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, CANDIDATES_PER_RETRIEVER);

    // 3. BM25 top-N, filtered before scoring.
    const idToIndex = new Map(store.chunks.map((c, i) => [c.chunkId, i] as const));
    const bm25 = store.bm25
      .search(query, CANDIDATES_PER_RETRIEVER, (id) => candidateSet.has(id))
      .flatMap((r) => {
        const i = idToIndex.get(r.id);
        return i === undefined ? [] : [{ i, score: r.score }];
      });

    // 4. Reciprocal rank fusion.
    const fusedMap = new Map<number, ScoredChunk["scores"]>();
    const add = (list: { i: number; score: number }[], key: "dense" | "bm25") => {
      list.forEach((item, rank) => {
        const entry = fusedMap.get(item.i) ?? { rrf: 0 };
        entry[key] = item.score;
        entry.rrf += 1 / (RRF_K + rank + 1);
        fusedMap.set(item.i, entry);
      });
    };
    add(dense, "dense");
    add(bm25, "bm25");
    const fused = [...fusedMap.entries()]
      .sort((a, b) => b[1].rrf - a[1].rrf || a[0] - b[0])
      .slice(0, RERANK_CANDIDATES)
      .map(([i, scores]) => ({ chunk: store.chunks[i]!, scores }));

    this.lastTrace.denseIds = dense.map((d) => store.chunks[d.i]!.chunkId);
    this.lastTrace.bm25Ids = bm25.map((d) => store.chunks[d.i]!.chunkId);
    this.lastTrace.fusedIds = fused.map((f) => f.chunk.chunkId);

    // 5. Rerank the (already team-filtered) fused list; fall back to RRF order on failure.
    try {
      const hits = await reranker.rerank(
        query,
        fused.map((f) => f.chunk.text),
        topK,
      );
      const chunks: ScoredChunk[] = hits.slice(0, topK).flatMap((h) => {
        const f = fused[h.index];
        return f
          ? [{ chunk: f.chunk, score: h.score, scores: { ...f.scores, rerank: h.score } }]
          : [];
      });
      chunks.sort((a, b) => b.score - a.score);
      return { chunks, rerankFallback: false };
    } catch (e) {
      logger.warn(
        { event: "rerank_fallback", reranker: reranker.name, err: (e as Error).name },
        "rerank failed; using RRF order",
      );
      return {
        chunks: fused
          .slice(0, topK)
          .map((f) => ({ chunk: f.chunk, score: f.scores.rrf, scores: f.scores })),
        rerankFallback: true,
      };
    }
  }
}
