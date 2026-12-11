// Network smoke test: node --import tsx scripts/smoke-embeddings.ts (needs OPENROUTER_API_KEY).
import { existsSync } from "node:fs";
import dotenv from "dotenv";
import { loadEnv } from "../src/config/env.js";
import { embeddingsConfigFromEnv } from "../src/ingest/build-index.js";
import { createEmbeddings } from "../src/retrieval/embeddings.js";

if (existsSync(".env")) dotenv.config({ quiet: true });
const env = loadEnv();
const emb = createEmbeddings(embeddingsConfigFromEnv(env));
const [a, b, c] = await emb.embedDocuments([
  "lost laptop report",
  "report a stolen device within 1 hour",
  "meal allowance",
]);
const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * (y[i] ?? 0), 0);
if (!a || !b || !c) throw new Error("missing vectors");
console.log(`model=${env.EMBEDDINGS_MODEL} dim=${a.length}`);
console.log(
  `sim(lost laptop, stolen device)=${dot(a, b).toFixed(3)} sim(lost laptop, meal allowance)=${dot(a, c).toFixed(3)}`,
);
if (!(dot(a, b) > dot(a, c))) {
  console.error("FAIL: the similar pair did not score higher");
  process.exit(1);
}
console.log("OK");
