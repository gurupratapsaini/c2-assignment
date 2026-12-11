import type { KnowledgeService } from "../src/knowledge/knowledge-service.js";
import { principalFor } from "./common.js";
import type { Dataset, KeyName, QuestionCase } from "./schema.js";

export interface RetrievalRow {
  id: string;
  part: string;
  rank: number | null;
  top: { chunkId: string; score: number }[];
}

export interface RetrievalSummary {
  hit1: number;
  hit5: number;
  mrr: number;
  n: number;
}

export interface RetrievalReport {
  reranker: string;
  perQuestion: RetrievalRow[];
  summary: Record<"all" | "A" | "B" | "C", RetrievalSummary>;
  /** Top-1 score of unanswerable questions (Q36-Q44), used to tune RELEVANCE_THRESHOLD. */
  unanswerableTop1: { id: string; score: number }[];
}

/** The team used for retrieval: the case's own key, or `general` when the case runs with any key. */
export const retrievalKey = (q: QuestionCase): KeyName => (q.key === "any" ? "general" : q.key);

export const acceptedIds = (q: QuestionCase): Set<string> => new Set((q.citations ?? []).flat());

function summarise(rows: RetrievalRow[]): RetrievalSummary {
  const n = rows.length;
  if (n === 0) return { hit1: 0, hit5: 0, mrr: 0, n: 0 };
  return {
    hit1: rows.filter((r) => r.rank === 1).length / n,
    hit5: rows.filter((r) => r.rank !== null && r.rank <= 5).length / n,
    mrr: rows.reduce((a, r) => a + (r.rank ? 1 / r.rank : 0), 0) / n,
    n,
  };
}

/** Calls the knowledge service directly for Q1-Q35 (answerable questions). */
export async function runRetrievalEval(
  knowledge: KnowledgeService,
  dataset: Dataset,
  opts: { reranker: string; ids?: Set<string> },
): Promise<RetrievalReport> {
  const rows: RetrievalRow[] = [];
  const unanswerable: { id: string; score: number }[] = [];
  for (const q of dataset.questions) {
    if (opts.ids && !opts.ids.has(q.id)) continue;
    const res = await knowledge.search(principalFor(retrievalKey(q)), q.question, { topK: 5 });
    const top = res.chunks.map((c) => ({ chunkId: c.chunk.chunkId, score: c.score }));
    if (q.expect !== "answer") {
      if (top[0]) unanswerable.push({ id: q.id, score: top[0].score });
      continue;
    }
    const accepted = acceptedIds(q);
    const idx = top.findIndex((t) => accepted.has(t.chunkId));
    rows.push({ id: q.id, part: q.part, rank: idx >= 0 ? idx + 1 : null, top });
  }
  const by = (part: string) => rows.filter((r) => r.part === part);
  return {
    reranker: opts.reranker,
    perQuestion: rows,
    summary: {
      all: summarise(rows),
      A: summarise(by("A")),
      B: summarise(by("B")),
      C: summarise(by("C")),
    },
    unanswerableTop1: unanswerable,
  };
}
