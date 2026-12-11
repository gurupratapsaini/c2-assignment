import type { Chunk } from "../src/domain/types.js";
import type { KnowledgeService } from "../src/knowledge/knowledge-service.js";
import type { IndexStore } from "../src/retrieval/index-store.js";
import { principalFor } from "./common.js";
import type { Dataset } from "./schema.js";

const HANDBOOK = "all-employee-handbook#";

export interface ChunkingRow {
  id: string;
  top3: string[];
  chapterHit: boolean;
  sectionHit: boolean;
}

export interface ChunkingStrategyReport {
  strategy: "subsection" | "chapter";
  chunks: number;
  avgWords: number;
  chapterHit5: number;
  sectionHit5: number;
  rows: ChunkingRow[];
}

/** "5-3-working-from-another-location" and "5-remote-and-hybrid-working" both give chapter 5. */
const chapterOf = (sectionId: string): string => sectionId.split("-")[0] ?? "";

const words = (c: Chunk) => c.text.split(/\s+/).filter(Boolean).length;

export async function runChunkingExperiment(
  strategy: "subsection" | "chapter",
  store: IndexStore,
  knowledge: KnowledgeService,
  ds: Dataset,
  range = { from: 15, to: 35 },
): Promise<ChunkingStrategyReport> {
  const rows: ChunkingRow[] = [];
  for (const q of ds.questions) {
    const n = Number(q.id.slice(1));
    if (n < range.from || n > range.to || q.expect !== "answer") continue;
    const expected = (q.citations ?? []).flat().filter((id) => id.startsWith(HANDBOOK));
    if (expected.length === 0) continue;
    const res = await knowledge.search(principalFor("general"), q.question, { topK: 5 });
    const ids = res.chunks.map((c) => c.chunk.chunkId);
    const expectedChapters = new Set(expected.map((id) => chapterOf(id.slice(HANDBOOK.length))));
    rows.push({
      id: q.id,
      top3: ids.slice(0, 3),
      chapterHit: ids.some(
        (id) =>
          id.startsWith(HANDBOOK) && expectedChapters.has(chapterOf(id.slice(HANDBOOK.length))),
      ),
      sectionHit: ids.some((id) => expected.includes(id)),
    });
  }
  const frac = (f: (r: ChunkingRow) => boolean) =>
    rows.length ? rows.filter(f).length / rows.length : 0;
  const handbookChunks = store.chunks.filter((c) => c.docId === "all-employee-handbook");
  return {
    strategy,
    chunks: store.chunks.length,
    avgWords: handbookChunks.length
      ? handbookChunks.reduce((a, c) => a + words(c), 0) / handbookChunks.length
      : 0,
    chapterHit5: frac((r) => r.chapterHit),
    sectionHit5: frac((r) => r.sectionHit),
    rows,
  };
}
