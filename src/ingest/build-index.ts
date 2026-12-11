import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import type { Embeddings } from "@langchain/core/embeddings";
import { loadEnv, type Env } from "../config/env.js";
import {
  createEmbeddings,
  embeddingsFingerprint,
  type EmbeddingsConfig,
} from "../retrieval/embeddings.js";
import { Bm25Index } from "../retrieval/bm25.js";
import { IndexStore, type IndexFile } from "../retrieval/index-store.js";
import { chunkDocs, type ChunkStrategy } from "./chunker.js";
import { loadDocs } from "./loader.js";
import { selectVersions } from "./versioning.js";

/** sha256 over sorted [sourcePath + "\0" + file bytes] of the `*.md` files in `docsDir`. */
export async function computeDocsHash(docsDir: string): Promise<string> {
  const entries = await readdir(docsDir, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => e.name)
    .sort();
  const hash = createHash("sha256");
  for (const f of files) {
    hash.update(f);
    hash.update("\0");
    hash.update(await readFile(path.join(docsDir, f)));
  }
  return hash.digest("hex");
}

export function embeddingsConfigFromEnv(env: Env): EmbeddingsConfig {
  return {
    provider: env.EMBEDDINGS_PROVIDER,
    model: env.EMBEDDINGS_MODEL,
    apiKey: env.OPENROUTER_API_KEY,
    baseURL: env.OPENROUTER_BASE_URL,
    batchSize: env.EMBEDDINGS_BATCH_SIZE,
    queryPrefix: env.EMBEDDINGS_QUERY_PREFIX,
    docPrefix: env.EMBEDDINGS_DOC_PREFIX,
    maxRetries: 6,
  };
}

export async function buildIndex(opts: {
  docsDir: string;
  strategy: ChunkStrategy;
  embeddings: Embeddings;
  fingerprint: string;
  outPath: string;
}): Promise<IndexFile> {
  const docs = selectVersions(await loadDocs(opts.docsDir));
  const chunks = chunkDocs(docs, opts.strategy);
  const raw = await opts.embeddings.embedDocuments(chunks.map((c) => c.text));
  if (raw.length !== chunks.length) throw new Error("embeddings count does not match chunk count");
  const vectors = raw.map((v) => v.map((x) => Math.round(x * 1e6) / 1e6));
  const dim = vectors[0]?.length ?? 0;
  const bm25 = Bm25Index.build(chunks.map((c) => ({ id: c.chunkId, text: c.text }))).toJSON();

  const file: IndexFile = {
    schemaVersion: 1,
    manifest: {
      builtAt: new Date().toISOString(),
      chunkStrategy: opts.strategy,
      embeddings: { fingerprint: opts.fingerprint, dim },
      docsHash: await computeDocsHash(opts.docsDir),
      docs: docs.map(({ body: _body, ...meta }) => ({
        ...meta,
        chunkCount: chunks.filter((c) => c.docId === meta.docId && meta.searchable).length,
      })),
    },
    chunks,
    vectors,
    bm25,
  };

  await mkdir(path.dirname(opts.outPath), { recursive: true });
  const tmp = `${opts.outPath}.tmp`;
  await writeFile(tmp, JSON.stringify(file));
  await rename(tmp, opts.outPath);
  return file;
}

/** Load the index; if it is missing or stale, build and save it. Fresh index: no embedding calls. */
export async function ensureIndex(
  env: Env,
  opts: {
    embeddings?: Embeddings;
    indexPath?: string;
    force?: boolean;
    log?: (msg: string) => void;
  } = {},
): Promise<IndexStore> {
  const cfg = embeddingsConfigFromEnv(env);
  const fingerprint = embeddingsFingerprint(cfg);
  const indexPath = opts.indexPath ?? env.INDEX_PATH;
  const docsHash = await computeDocsHash(env.DOCS_DIR);
  const expected = { fingerprint, chunkStrategy: env.CHUNK_STRATEGY, docsHash };

  if (!opts.force) {
    const existing = await IndexStore.load(indexPath);
    if (existing && !existing.isStale(expected)) return existing;
  }
  opts.log?.(`Building index ${indexPath} (${env.CHUNK_STRATEGY})…`);
  await buildIndex({
    docsDir: env.DOCS_DIR,
    strategy: env.CHUNK_STRATEGY,
    embeddings: opts.embeddings ?? createEmbeddings(cfg),
    fingerprint,
    outPath: indexPath,
  });
  const built = await IndexStore.load(indexPath);
  if (!built) throw new Error("index was written but could not be read back");
  return built;
}

/** Path of the index for a strategy: `index.json` for subsection, `index.chapter.json` for chapter. */
export function indexPathFor(env: Env, strategy: ChunkStrategy): string {
  if (strategy === env.CHUNK_STRATEGY && strategy === "subsection") return env.INDEX_PATH;
  const dir = path.dirname(env.INDEX_PATH);
  return strategy === "subsection" ? env.INDEX_PATH : path.join(dir, "index.chapter.json");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const strategyArg = args.indexOf("--strategy");
  const strategy = (strategyArg >= 0 ? args[strategyArg + 1] : undefined) as
    ChunkStrategy | undefined;
  if (strategy !== undefined && strategy !== "subsection" && strategy !== "chapter") {
    console.error("--strategy must be subsection or chapter");
    process.exit(1);
  }
  dotenv.config({ quiet: true });
  const base = loadEnv();
  const env: Env = { ...base, CHUNK_STRATEGY: strategy ?? base.CHUNK_STRATEGY };
  const started = Date.now();
  const store = await ensureIndex(env, {
    indexPath: indexPathFor(env, env.CHUNK_STRATEGY),
    force: args.includes("--force"),
    log: (m) => console.log(m),
  });
  const m = store.manifest;
  console.log(`Index: ${indexPathFor(env, env.CHUNK_STRATEGY)} (strategy ${m.chunkStrategy})`);
  console.log(
    `Docs loaded: ${m.docs.length}, skipped (superseded): ${m.docs.filter((d) => !d.searchable).length}`,
  );
  for (const d of m.docs) {
    console.log(
      `  ${d.docId} v${d.version} ${d.searchable ? `${d.chunkCount} chunks` : "skipped (superseded)"}`,
    );
  }
  console.log(
    `Chunks: ${store.chunks.length}, dimension: ${m.embeddings.dim}, time: ${Date.now() - started} ms`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`ingest failed: ${(e as Error).message}`);
    process.exit(1);
  });
}
