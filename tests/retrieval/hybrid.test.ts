import { beforeAll, describe, expect, it } from "vitest";
import { allowedDocTeams } from "../../src/config/policy.js";
import { HybridRetriever } from "../../src/retrieval/hybrid.js";
import type { IndexStore } from "../../src/retrieval/index-store.js";
import type { Reranker } from "../../src/retrieval/reranker.js";
import { FakeEmbeddings, RecordingReranker, sampleStore, silentLogger } from "../helpers.js";

let store: IndexStore;
beforeAll(async () => {
  store = await sampleStore();
});

describe("HybridRetriever", () => {
  it("H1: a general principal never has restricted chunks as candidates", async () => {
    const reranker = new RecordingReranker();
    const r = new HybridRetriever({
      store,
      embeddings: new FakeEmbeddings(),
      reranker,
      logger: silentLogger,
    });
    const res = await r.retrieve("salary band C", allowedDocTeams("general"), 5);
    expect(r.lastTrace!.candidateIds.some((id) => /^(hr|finance)-/.test(id))).toBe(false);
    for (const stage of [r.lastTrace!.denseIds, r.lastTrace!.bm25Ids, r.lastTrace!.fusedIds]) {
      expect(stage.some((id) => /^(hr|finance)-/.test(id))).toBe(false);
    }
    const restrictedText = store.chunks.filter((c) => c.team !== "all").map((c) => c.text);
    for (const texts of reranker.received) {
      expect(texts.some((t) => restrictedText.includes(t))).toBe(false);
    }
    expect(res.chunks.every((c) => c.chunk.team === "all")).toBe(true);
  });

  it("H2: an empty allowed set calls neither embeddings nor reranker", async () => {
    const emb = new FakeEmbeddings();
    const reranker = new RecordingReranker();
    const r = new HybridRetriever({ store, embeddings: emb, reranker, logger: silentLogger });
    const res = await r.retrieve("anything", new Set(), 5);
    expect(res).toEqual({ chunks: [], rerankFallback: false });
    expect(emb.calls).toBe(0);
    expect(reranker.received).toHaveLength(0);
  });

  it("H3: a failing reranker falls back to RRF order", async () => {
    const failing: Reranker = {
      name: "openrouter",
      rerank: async () => {
        throw new Error("down");
      },
    };
    const r = new HybridRetriever({
      store,
      embeddings: new FakeEmbeddings(),
      reranker: failing,
      logger: silentLogger,
    });
    const res = await r.retrieve("annual leave days", allowedDocTeams("hr"), 3);
    expect(res.rerankFallback).toBe(true);
    expect(res.chunks).toHaveLength(3);
    expect(res.chunks.map((c) => c.chunk.chunkId)).toEqual(r.lastTrace!.fusedIds.slice(0, 3));
  });

  it("H4: topK limits results, sorted by score", async () => {
    const r = new HybridRetriever({
      store,
      embeddings: new FakeEmbeddings(),
      reranker: new RecordingReranker(),
      logger: silentLogger,
    });
    const res = await r.retrieve(
      "remote working from another location",
      allowedDocTeams("general"),
      3,
    );
    expect(res.chunks.length).toBeLessThanOrEqual(3);
    const scores = res.chunks.map((c) => c.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it("H5: keyword-only matches reach the fused list", async () => {
    const r = new HybridRetriever({
      store,
      embeddings: new FakeEmbeddings(),
      reranker: new RecordingReranker(),
      logger: silentLogger,
    });
    await r.retrieve("office hours 9:30 18:00", allowedDocTeams("general"), 5);
    expect(r.lastTrace!.bm25Ids).toContain("all-office-holiday-list#office-hours");
    expect(r.lastTrace!.fusedIds).toContain("all-office-holiday-list#office-hours");
  });

  it("hr principal can retrieve HR content", async () => {
    const r = new HybridRetriever({
      store,
      embeddings: new FakeEmbeddings(),
      reranker: new RecordingReranker(),
      logger: silentLogger,
    });
    const res = await r.retrieve("salary range Band C", allowedDocTeams("hr"), 5);
    expect(res.chunks.map((c) => c.chunk.chunkId)).toContain("hr-salary-bands#band-structure");
  });
});
