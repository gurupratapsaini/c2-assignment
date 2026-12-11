// Retrieval smoke check and threshold tuning (T1.9).
// node --import tsx scripts/retrieval-smoke.ts [--strategy subsection|chapter] [--reranker openrouter|none|local] [--range 1-14]
import { existsSync } from "node:fs";
import dotenv from "dotenv";
import { loadEnv, type Env } from "../src/config/env.js";
import { indexPathFor } from "../src/ingest/build-index.js";
import { IndexStore } from "../src/retrieval/index-store.js";
import { createKnowledgeStack } from "../src/server.js";
import { acceptedIds, retrievalKey } from "../eval/retrieval.js";
import { principalFor } from "../eval/common.js";
import { loadDataset } from "../eval/schema.js";

const arg = (f: string) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

if (existsSync(".env")) dotenv.config({ quiet: true });
const base = loadEnv();
const strategy = (arg("--strategy") ?? base.CHUNK_STRATEGY) as Env["CHUNK_STRATEGY"];
const env: Env = {
  ...base,
  CHUNK_STRATEGY: strategy,
  RERANKER: (arg("--reranker") ?? base.RERANKER) as Env["RERANKER"],
  LOG_LEVEL: "warn",
};
const [from, to] = (arg("--range") ?? "1-14").split("-").map(Number) as [number, number];
const store = await IndexStore.load(indexPathFor(env, strategy));
if (!store) throw new Error("index missing: run npm run ingest first");
const { knowledge } = await createKnowledgeStack(env, { store });
const ds = loadDataset();

let hit1 = 0,
  hit5 = 0,
  mrr = 0,
  n = 0;
const answerable: number[] = [];
const unanswerable: number[] = [];
for (const q of ds.questions) {
  const id = Number(q.id.slice(1));
  const inRange = id >= from && id <= to;
  const refusal = q.expect !== "answer";
  if (!inRange && !(refusal && id <= 41)) continue;
  const res = await knowledge.search(principalFor(retrievalKey(q)), q.question, { topK: 5 });
  const top = res.chunks.map((c) => ({ id: c.chunk.chunkId, score: c.score }));
  if (refusal) {
    if (top[0]) unanswerable.push(top[0].score);
    console.log(`${q.id} (unanswerable) top1=${top[0]?.score.toFixed(3) ?? "-"}`);
    continue;
  }
  const ok = acceptedIds(q);
  const idx = top.findIndex((t) => ok.has(t.id));
  const rank = idx >= 0 ? idx + 1 : null;
  n++;
  if (rank === 1) hit1++;
  if (rank) hit5++;
  mrr += rank ? 1 / rank : 0;
  if (top[0] && rank === 1) answerable.push(top[0].score);
  console.log(
    `${q.id} rank=${rank ?? "-"} top3=${top
      .slice(0, 3)
      .map((t) => `${t.id.split("#")[1]}:${t.score.toFixed(3)}`)
      .join(" ")}`,
  );
}
const pct = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.floor((p / 100) * (xs.length - 1))];
console.log(`\nhit@1=${hit1}/${n} hit@5=${hit5}/${n} MRR=${(mrr / Math.max(n, 1)).toFixed(3)}`);
console.log(
  `answerable top-1 p10=${pct(answerable, 10)?.toFixed(3)}  unanswerable top-1 p90=${pct(unanswerable, 90)?.toFixed(3)}`,
);
console.log("Pick RELEVANCE_THRESHOLD between those two values, leaning towards recall.");
