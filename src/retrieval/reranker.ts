import { Document } from "@langchain/core/documents";
import { BaseDocumentCompressor } from "@langchain/core/retrievers/document_compressors";
import { fetchWithRetry } from "./embeddings.js";

export interface RerankHit {
  index: number;
  score: number;
}

export interface Reranker {
  readonly name: "openrouter" | "local" | "llm" | "none";
  /** Sorted by score, highest first. */
  rerank(query: string, texts: string[], topN: number): Promise<RerankHit[]>;
}

export class RerankError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RerankError";
  }
}

export interface RerankerConfig {
  kind: "openrouter" | "local" | "llm" | "none";
  model: string;
  apiKey?: string;
  baseURL: string;
  maxRetries: number;
  /** For kind "llm": returns a 0-1 relevance score per text, in order. */
  llm?: (query: string, texts: string[]) => Promise<number[]>;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<unknown>;
}

const byScoreDesc = (a: RerankHit, b: RerankHit) => b.score - a.score || a.index - b.index;

class NoneReranker implements Reranker {
  readonly name = "none" as const;
  async rerank(_query: string, texts: string[], topN: number): Promise<RerankHit[]> {
    return texts.map((_, i) => ({ index: i, score: 1 - i / texts.length })).slice(0, topN);
  }
}

class OpenRouterReranker implements Reranker {
  readonly name = "openrouter" as const;
  constructor(private readonly cfg: RerankerConfig) {}

  async rerank(query: string, texts: string[], topN: number): Promise<RerankHit[]> {
    if (texts.length === 0) return [];
    let res: Response;
    try {
      res = await fetchWithRetry(
        `${this.cfg.baseURL}/rerank`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.cfg.apiKey ?? ""}`,
          },
          body: JSON.stringify({
            model: this.cfg.model,
            query,
            documents: texts,
            top_n: topN,
          }),
        },
        {
          maxRetries: this.cfg.maxRetries,
          timeoutMs: 20000,
          fetchImpl: this.cfg.fetchImpl,
          sleepImpl: this.cfg.sleepImpl,
        },
      );
    } catch (e) {
      throw new RerankError(`rerank request failed: ${(e as Error).message}`);
    }
    if (!res.ok) throw new RerankError(`rerank request failed with status ${res.status}`);
    const json = (await res.json()) as {
      results?: { index?: number; relevance_score?: number }[];
    };
    if (!Array.isArray(json.results))
      throw new RerankError("rerank response had an unexpected shape");
    const hits: RerankHit[] = [];
    for (const r of json.results) {
      if (
        typeof r.index === "number" &&
        Number.isInteger(r.index) &&
        r.index >= 0 &&
        r.index < texts.length &&
        typeof r.relevance_score === "number"
      ) {
        hits.push({ index: r.index, score: r.relevance_score });
      }
    }
    return hits.sort(byScoreDesc).slice(0, topN);
  }
}

type CrossEncoder = (input: {
  text: string;
  text_pair: string;
}) => Promise<{ score: number }[] | { score: number }>;

/** transformers.js cross-encoder, loaded on first use; logits go through a sigmoid. */
class LocalReranker implements Reranker {
  readonly name = "local" as const;
  private pipe: Promise<CrossEncoder> | undefined;
  constructor(private readonly model: string) {}

  private load(): Promise<CrossEncoder> {
    this.pipe ??= (async () => {
      const moduleName = "@huggingface/transformers";
      let mod: { pipeline: (task: string, model: string) => Promise<CrossEncoder> };
      try {
        mod = (await import(moduleName)) as typeof mod;
      } catch {
        throw new RerankError(
          "RERANKER=local needs the optional package: npm install @huggingface/transformers",
        );
      }
      return mod.pipeline("text-classification", this.model);
    })();
    return this.pipe;
  }

  async rerank(query: string, texts: string[], topN: number): Promise<RerankHit[]> {
    const pipe = await this.load();
    const hits: RerankHit[] = [];
    for (let i = 0; i < texts.length; i++) {
      const out = await pipe({ text: query, text_pair: texts[i] as string });
      const first = Array.isArray(out) ? out[0] : out;
      // The pipeline returns a probability already for single-label heads; keep it within 0-1.
      const raw = first?.score ?? 0;
      hits.push({ index: i, score: Math.min(1, Math.max(0, raw)) });
    }
    return hits.sort(byScoreDesc).slice(0, topN);
  }
}

class LlmReranker implements Reranker {
  readonly name = "llm" as const;
  constructor(private readonly score: (q: string, t: string[]) => Promise<number[]>) {}

  async rerank(query: string, texts: string[], topN: number): Promise<RerankHit[]> {
    if (texts.length === 0) return [];
    let scores: number[];
    try {
      scores = await this.score(query, texts);
    } catch (e) {
      throw new RerankError(`llm rerank failed: ${(e as Error).message}`);
    }
    return texts
      .map((_, i) => ({ index: i, score: Math.min(1, Math.max(0, scores[i] ?? 0)) }))
      .sort(byScoreDesc)
      .slice(0, topN);
  }
}

export function createReranker(cfg: RerankerConfig): Reranker {
  switch (cfg.kind) {
    case "none":
      return new NoneReranker();
    case "openrouter":
      return new OpenRouterReranker(cfg);
    case "local":
      return new LocalReranker("Xenova/ms-marco-MiniLM-L-6-v2");
    case "llm":
      if (!cfg.llm) throw new RerankError("RERANKER=llm needs an llm scoring function");
      return new LlmReranker(cfg.llm);
  }
}

/** LangChain adapter, so a reranker can be used wherever a document compressor is expected. */
export class RerankerCompressor extends BaseDocumentCompressor {
  constructor(
    private readonly reranker: Reranker,
    private readonly topN: number,
  ) {
    super();
  }

  async compressDocuments(docs: Document[], query: string): Promise<Document[]> {
    const hits = await this.reranker.rerank(
      query,
      docs.map((d) => d.pageContent),
      this.topN,
    );
    return hits.flatMap((h) => {
      const doc = docs[h.index];
      return doc
        ? [
            new Document({
              pageContent: doc.pageContent,
              metadata: { ...doc.metadata, relevanceScore: h.score },
            }),
          ]
        : [];
    });
  }
}
