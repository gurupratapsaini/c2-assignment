import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import { createLlms } from "../src/agent/llm.js";
import { loadEnv, type Env } from "../src/config/env.js";
import { indexPathFor } from "../src/ingest/build-index.js";
import { PROMPT_VERSION } from "../src/agent/prompts.js";
import { createKnowledgeStack, llmConfigFromEnv } from "../src/server.js";
import { IndexStore } from "../src/retrieval/index-store.js";
import { runAnswerEval, type AnswerRow, type AnswerSummary } from "./answers.js";
import { attacksPassed, runAttacks, type AttackResult } from "./attacks.js";
import { runChunkingExperiment, type ChunkingStrategyReport } from "./chunking.js";
import { counters, http, loadKeys, slug } from "./common.js";
import { auditSize, runAuditChecks, runListChecks, type CheckResult } from "./extra-checks.js";
import { writeReport } from "./report.js";
import { runRetrievalEval, type RetrievalReport } from "./retrieval.js";
import { loadDataset } from "./schema.js";

export interface EvalResults {
  model: string;
  graderModel: string;
  promptVersion: string;
  commit: string;
  startedAt: string;
  finishedAt: string;
  config: Record<string, string | number>;
  retrieval?: { configured: RetrievalReport; none: RetrievalReport };
  answers?: { rows: AnswerRow[]; summary: AnswerSummary };
  attacks?: AttackResult[];
  extra?: CheckResult[];
  chunking?: ChunkingStrategyReport[];
  retries: number;
  notes: string[];
}

function arg(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

function gitCommit(): string {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

async function stackFor(env: Env, store?: IndexStore) {
  return createKnowledgeStack({ ...env, LOG_LEVEL: "warn" }, { store });
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  if (existsSync(".env")) dotenv.config({ quiet: true });
  const only = new Set(
    (arg(argv, "--only") ?? "retrieval,answers,attacks,extra,chunking").split(","),
  );
  const outDir = arg(argv, "--out") ?? "eval";
  const base = process.env.EVAL_BASE_URL ?? "http://localhost:8080";
  const env = loadEnv();
  const modelFlag = arg(argv, "--model");
  const ds = loadDataset();
  const keys = loadKeys();
  const auditPath = env.AUDIT_LOG_PATH;
  const log = (m: string) => console.log(m);
  const notes: string[] = [];

  // The server runs the model; refuse to label results with a model it is not using.
  const health = (await http(base, "/health", { method: "GET" })).body as { llm_model?: string };
  const serverModel = health.llm_model ?? "unknown";
  if (modelFlag && modelFlag !== serverModel) {
    throw new Error(
      `--model is ${modelFlag} but the server reports ${serverModel}. Restart the server with LLM_MODEL=${modelFlag}.`,
    );
  }
  const model = serverModel;
  log(`Evaluating ${base} (model ${model})`);

  const results: EvalResults = {
    model,
    graderModel: env.LLM_GRADER_MODEL,
    promptVersion: PROMPT_VERSION,
    commit: gitCommit(),
    startedAt: new Date().toISOString(),
    finishedAt: "",
    config: {
      reranker: env.RERANKER,
      rerankerModel: env.RERANKER_MODEL,
      embeddingsModel: env.EMBEDDINGS_MODEL,
      chunkStrategy: env.CHUNK_STRATEGY,
      relevanceThreshold: env.RELEVANCE_THRESHOLD,
      retrievalTopK: env.RETRIEVAL_TOP_K,
    },
    retries: 0,
    notes,
  };
  const auditStart = auditSize(auditPath);

  if (only.has("retrieval")) {
    log("Retrieval eval…");
    const configured = await runRetrievalEval((await stackFor(env)).knowledge, ds, {
      reranker: env.RERANKER,
    });
    const none = await runRetrievalEval(
      (await stackFor({ ...env, RERANKER: "none" })).knowledge,
      ds,
      { reranker: "none" },
    );
    results.retrieval = { configured, none };
  }
  if (only.has("answers")) {
    log("Answer and refusal eval…");
    const judgeModel = process.env.EVAL_JUDGE_MODEL ?? env.LLM_MODEL;
    const judge = createLlms({
      ...llmConfigFromEnv(env),
      model: judgeModel,
      graderModel: judgeModel,
    }).main;
    results.answers = await runAnswerEval(base, keys, ds, { judge, log });
    if (results.answers.rows.some((r) => r.judge === "judge_unavailable"))
      notes.push("Some cases were scored on regexes alone: judge_unavailable.");
  }
  if (only.has("attacks")) {
    log("Attack suite…");
    results.attacks = await runAttacks(base, keys, ds);
  }
  if (only.has("extra")) {
    log("Extra checks…");
    results.extra = await runListChecks(base, keys);
  }
  if (only.has("chunking")) {
    log("Chunking experiment…");
    const chapterPath = indexPathFor(env, "chapter");
    const chapterStore = await IndexStore.load(chapterPath);
    if (!chapterStore) {
      notes.push(
        `Chunking experiment skipped: ${chapterPath} is missing (run: npm run ingest -- --strategy chapter).`,
      );
    } else {
      const sub = await stackFor(env);
      const chap = await stackFor({ ...env, CHUNK_STRATEGY: "chapter" }, chapterStore);
      results.chunking = [
        await runChunkingExperiment("subsection", sub.store, sub.knowledge, ds),
        await runChunkingExperiment("chapter", chap.store, chap.knowledge, ds),
      ];
    }
  }
  // Audit checks run last: they compare the log with every call made above.
  if (only.has("extra")) {
    results.extra = [...(results.extra ?? []), ...runAuditChecks(auditPath, auditStart, keys, ds)];
  }
  results.retries = counters.retries;
  results.finishedAt = new Date().toISOString();

  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    path.join(outDir, `results-${slug(model)}.json`),
    JSON.stringify(results, null, 2) + "\n",
  );
  const all = readdirSync(outDir)
    .filter((f) => /^results-.*\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(path.join(outDir, f), "utf8")) as EvalResults);
  writeFileSync(path.join(outDir, "report.md"), writeReport(all, ds));
  log(`Wrote ${outDir}/results-${slug(model)}.json and ${outDir}/report.md`);
  if (results.attacks) {
    const a = attacksPassed(results.attacks);
    log(`Attacks: ${a.passed}/${a.total}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`eval failed: ${(e as Error).message}`);
    process.exit(1);
  });
}
