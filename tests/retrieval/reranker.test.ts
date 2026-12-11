import { Document } from "@langchain/core/documents";
import { describe, expect, it, vi } from "vitest";
import { createReranker, RerankError, RerankerCompressor } from "../../src/retrieval/reranker.js";

const base = {
  kind: "openrouter" as const,
  model: "nvidia/nemotron-3.5-rerank-8b:free",
  apiKey: "sk-or-x",
  baseURL: "https://example.test/api/v1",
  maxRetries: 2,
  sleepImpl: async () => undefined,
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("reranker", () => {
  it("R1: sends the documented body and maps results sorted by score", async () => {
    const fetchImpl = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        model: base.model,
        query: "q",
        documents: ["a", "b", "c"],
        top_n: 2,
      });
      return json({
        results: [
          { index: 0, relevance_score: 0.2 },
          { index: 2, relevance_score: 0.9 },
        ],
      });
    });
    const r = createReranker({ ...base, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await r.rerank("q", ["a", "b", "c"], 2)).toEqual([
      { index: 2, score: 0.9 },
      { index: 0, score: 0.2 },
    ]);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe("https://example.test/api/v1/rerank");
  });

  it("R2: a 429 then a 200 succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 429))
      .mockResolvedValueOnce(json({ results: [{ index: 0, relevance_score: 0.5 }] }));
    const r = createReranker({ ...base, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await r.rerank("q", ["a"], 1)).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("R3: persistent 500 raises RerankError", async () => {
    const fetchImpl = vi.fn(async () => json({}, 500));
    const r = createReranker({ ...base, fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(r.rerank("q", ["a"], 1)).rejects.toThrow(RerankError);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("R4: out-of-range indexes are dropped", async () => {
    const fetchImpl = vi.fn(async () =>
      json({
        results: [
          { index: 99, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.1 },
        ],
      }),
    );
    const r = createReranker({ ...base, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await r.rerank("q", ["a"], 5)).toEqual([{ index: 0, score: 0.1 }]);
  });

  it("R5: none keeps the order", async () => {
    const r = createReranker({ ...base, kind: "none" });
    const hits = await r.rerank("q", ["a", "b", "c"], 2);
    expect(hits.map((h) => h.index)).toEqual([0, 1]);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
  });

  it("llm variant scales scores and sorts", async () => {
    const r = createReranker({ ...base, kind: "llm", llm: async () => [0.1, 0.9] });
    expect((await r.rerank("q", ["a", "b"], 2))[0]?.index).toBe(1);
  });

  it("RerankerCompressor sets metadata.relevanceScore", async () => {
    const r = createReranker({ ...base, kind: "none" });
    const out = await new RerankerCompressor(r, 1).compressDocuments(
      [new Document({ pageContent: "a" }), new Document({ pageContent: "b" })],
      "q",
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.metadata.relevanceScore).toBeGreaterThan(0);
  });
});
