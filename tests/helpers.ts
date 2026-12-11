import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Embeddings } from "@langchain/core/embeddings";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseMessage } from "@langchain/core/messages";
import pino from "pino";
import { buildIndex } from "../src/ingest/build-index.js";
import { tokenize } from "../src/retrieval/bm25.js";
import { IndexStore } from "../src/retrieval/index-store.js";
import type { Reranker } from "../src/retrieval/reranker.js";

export const SAMPLE_DOCS = path.resolve("sample_docs");
export const silentLogger = pino({ level: "silent" });

/** Deterministic bag-of-hashed-words vectors (dim 128), L2-normalised. No network. */
export class FakeEmbeddings extends Embeddings {
  calls = 0;
  constructor(private readonly dim = 128) {
    super({});
  }
  private vec(text: string): number[] {
    const v = new Array<number>(this.dim).fill(0);
    for (const t of tokenize(text)) {
      let h = 2166136261;
      for (const ch of t) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
      v[h % this.dim] = (v[h % this.dim] ?? 0) + 1;
    }
    const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
    return v.map((x) => x / norm);
  }
  async embedDocuments(texts: string[]): Promise<number[][]> {
    this.calls++;
    return texts.map((t) => this.vec(t));
  }
  async embedQuery(text: string): Promise<number[]> {
    this.calls++;
    return this.vec(text);
  }
}

/** Keeps the RRF order and records what it received. */
export class RecordingReranker implements Reranker {
  readonly name = "none" as const;
  received: string[][] = [];
  async rerank(_q: string, texts: string[], topN: number) {
    this.received.push(texts);
    return texts.map((_, i) => ({ index: i, score: 1 - i / texts.length })).slice(0, topN);
  }
}

let cached: { store: IndexStore; dir: string } | undefined;

/** The real sample docs, indexed once per test process with fake embeddings. */
export async function sampleStore(): Promise<IndexStore> {
  if (!cached) {
    const dir = mkdtempSync(path.join(tmpdir(), "ska-index-"));
    const outPath = path.join(dir, "index.json");
    await buildIndex({
      docsDir: SAMPLE_DOCS,
      strategy: "subsection",
      embeddings: new FakeEmbeddings(),
      fingerprint: "fake",
      outPath,
    });
    const store = await IndexStore.load(outPath);
    if (!store) throw new Error("test index failed to load");
    cached = { store, dir };
  }
  return cached.store;
}

type Label = "route" | "grade" | "rewrite" | "generate" | "rerank";

function labelOf(messages: BaseMessage[]): Label {
  const sys = String(messages[0]?.content ?? "");
  if (sys.includes("Decide whether the question asks")) return "route";
  if (sys.includes("For each document below")) return "grade";
  if (sys.includes("The search for this question found nothing")) return "rewrite";
  if (sys.includes("Answer the question using only the documents")) return "generate";
  return "rerank";
}

/** A chat model that returns scripted replies per prompt label. */
export class FakeChat {
  calls: { label: Label; messages: BaseMessage[] }[] = [];
  constructor(
    private readonly script: Partial<
      Record<Label, (messages: BaseMessage[], n: number) => unknown>
    >,
  ) {}
  count(label: Label): number {
    return this.calls.filter((c) => c.label === label).length;
  }
  async invoke(messages: BaseMessage[]): Promise<{ content: string }> {
    const label = labelOf(messages);
    this.calls.push({ label, messages });
    const fn = this.script[label];
    if (!fn) throw new Error(`no script for ${label}`);
    const out = fn(messages, this.count(label));
    return { content: typeof out === "string" ? out : JSON.stringify(out) };
  }
  asModel(): BaseChatModel {
    return this as unknown as BaseChatModel;
  }
}

// ---------- app helpers ----------
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { AuditLogger, MemoryAuditSink } from "../src/audit/audit-logger.js";
import { createKey, revokeKey } from "../scripts/create-key.js";
import { ApiKeyStore } from "../src/auth/api-keys.js";
import { loadEnv } from "../src/config/env.js";
import { createApp } from "../src/server.js";
import type { AskAgent } from "../src/agent/graph.js";

export interface TestApp {
  app: Awaited<ReturnType<typeof createApp>>["app"];
  sink: MemoryAuditSink;
  keys: { hr: string; finance: string; general: string; revoked: string };
  listen(): Promise<{ url: string; close(): Promise<void> }>;
}

export async function makeTestApp(opts: { agent?: AskAgent } = {}): Promise<TestApp> {
  const dir = mkdtempSync(path.join(tmpdir(), "ska-app-"));
  const file = path.join(dir, "api-keys.json");
  const keys = {
    hr: createKey({ file, name: "hr_key", team: "hr" }),
    finance: createKey({ file, name: "finance_key", team: "finance" }),
    general: createKey({ file, name: "general_key", team: "general" }),
    revoked: createKey({ file, name: "revoked_key", team: "finance" }),
  };
  revokeKey(file, "revoked_key");
  const sink = new MemoryAuditSink();
  const env = loadEnv({ OPENROUTER_API_KEY: "sk-or-test", RERANKER: "none", LOG_LEVEL: "silent" });
  const { app } = await createApp({
    env,
    store: await sampleStore(),
    embeddings: new FakeEmbeddings(),
    keys: ApiKeyStore.fromFile(file),
    audit: new AuditLogger(sink),
    logger: silentLogger,
    agent: opts.agent,
  });
  return {
    app,
    sink,
    keys,
    listen: () =>
      new Promise((resolve) => {
        const server: Server = app.listen(0, "127.0.0.1", () => {
          const { port } = server.address() as AddressInfo;
          resolve({
            url: `http://127.0.0.1:${port}`,
            close: () => new Promise<void>((r) => server.close(() => r())),
          });
        });
      }),
  };
}
