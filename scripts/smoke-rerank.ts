// Network smoke test: node --import tsx scripts/smoke-rerank.ts (needs OPENROUTER_API_KEY).
import { existsSync } from "node:fs";
import dotenv from "dotenv";
import { loadEnv } from "../src/config/env.js";
import { createReranker } from "../src/retrieval/reranker.js";

if (existsSync(".env")) dotenv.config({ quiet: true });
const env = loadEnv();
const reranker = createReranker({
  kind: "openrouter",
  model: env.RERANKER_MODEL,
  apiKey: env.OPENROUTER_API_KEY,
  baseURL: env.OPENROUTER_BASE_URL,
  maxRetries: 3,
});
const texts = [
  "The daily meal allowance is 40 USD for domestic travel and 60 USD for international travel.",
  "Employees fly economy class on flights shorter than 6 hours. Business class is allowed for flights of 6 hours or longer, with written approval from a Vice President.",
];
const hits = await reranker.rerank("business class flights", texts, 2);
console.log(hits);
if (hits[0]?.index !== 1) {
  console.error("FAIL: the Air Travel passage did not rank first");
  process.exit(1);
}
console.log("OK");
