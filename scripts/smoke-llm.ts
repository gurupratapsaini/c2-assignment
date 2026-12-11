// Network smoke test: node --import tsx scripts/smoke-llm.ts [--model openai/gpt-4o-mini] (needs OPENROUTER_API_KEY).
import { existsSync } from "node:fs";
import dotenv from "dotenv";
import { createLlms } from "../src/agent/llm.js";
import { loadEnv } from "../src/config/env.js";
import { llmConfigFromEnv } from "../src/server.js";

if (existsSync(".env")) dotenv.config({ quiet: true });
const env = loadEnv();
const i = process.argv.indexOf("--model");
const models = [
  env.LLM_MODEL,
  ...(i >= 0 && process.argv[i + 1] ? [process.argv[i + 1] as string] : []),
];
for (const model of models) {
  const { main } = createLlms({ ...llmConfigFromEnv(env), model, graderModel: model });
  const started = Date.now();
  const reply = await main.invoke("Reply with the word OK");
  const text = typeof reply.content === "string" ? reply.content : JSON.stringify(reply.content);
  console.log(`${model}: ${Date.now() - started} ms: ${text.slice(0, 80)}`);
}
