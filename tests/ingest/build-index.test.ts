import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../../src/config/env.js";
import {
  buildIndex,
  computeDocsHash,
  ensureIndex,
  embeddingsConfigFromEnv,
} from "../../src/ingest/build-index.js";
import { embeddingsFingerprint } from "../../src/retrieval/embeddings.js";
import { IndexStore } from "../../src/retrieval/index-store.js";
import { FakeEmbeddings, SAMPLE_DOCS } from "../helpers.js";

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "ska-build-"));
  const docs = path.join(dir, "docs");
  cpSync(SAMPLE_DOCS, docs, { recursive: true });
  const env = loadEnv({
    OPENROUTER_API_KEY: "k",
    DOCS_DIR: docs,
    INDEX_PATH: path.join(dir, "index.json"),
  });
  return { dir, docs, env };
}

describe("index build and store", () => {
  it("builds once, then ensureIndex makes no embedding calls", async () => {
    const { env } = setup();
    const emb = new FakeEmbeddings();
    await ensureIndex(env, { embeddings: emb });
    const callsAfterBuild = emb.calls;
    expect(callsAfterBuild).toBeGreaterThan(0);
    const store = await ensureIndex(env, { embeddings: emb });
    expect(emb.calls).toBe(callsAfterBuild);
    expect(store.chunks.length).toBeGreaterThan(100);
    expect(store.manifest.docs.filter((d) => !d.searchable)).toHaveLength(1);
    expect(store.chunks.some((c) => c.docId === "hr-leave-policy" && c.version === "1.0")).toBe(
      false,
    );
  });

  it("the docs hash is stable and changes with the content", async () => {
    const { docs } = setup();
    const a = await computeDocsHash(docs);
    expect(await computeDocsHash(docs)).toBe(a);
    writeFileSync(
      path.join(docs, "all_code_of_conduct.md"),
      readFileSync(path.join(docs, "all_code_of_conduct.md"), "utf8") + "\nmore\n",
    );
    expect(await computeDocsHash(docs)).not.toBe(a);
  });

  it("isStale reflects fingerprint, strategy and docs hash", async () => {
    const { env } = setup();
    const store = await ensureIndex(env, { embeddings: new FakeEmbeddings() });
    const fingerprint = embeddingsFingerprint(embeddingsConfigFromEnv(env));
    const fresh = {
      fingerprint,
      chunkStrategy: "subsection" as const,
      docsHash: store.manifest.docsHash,
    };
    expect(store.isStale(fresh)).toBe(false);
    expect(store.isStale({ ...fresh, fingerprint: "other" })).toBe(true);
    expect(store.isStale({ ...fresh, chunkStrategy: "chapter" })).toBe(true);
    expect(store.isStale({ ...fresh, docsHash: "x" })).toBe(true);
  });

  it("a changed doc triggers a rebuild", async () => {
    const { env, docs } = setup();
    const emb = new FakeEmbeddings();
    await ensureIndex(env, { embeddings: emb });
    const before = emb.calls;
    writeFileSync(
      path.join(docs, "all_code_of_conduct.md"),
      readFileSync(path.join(docs, "all_code_of_conduct.md"), "utf8") + "\nextra line\n",
    );
    await ensureIndex(env, { embeddings: emb });
    expect(emb.calls).toBeGreaterThan(before);
  });

  it("load returns null for a missing file or mismatched vectors", async () => {
    const { dir, docs } = setup();
    expect(await IndexStore.load(path.join(dir, "missing.json"))).toBeNull();
    const out = path.join(dir, "i.json");
    const file = await buildIndex({
      docsDir: docs,
      strategy: "subsection",
      embeddings: new FakeEmbeddings(),
      fingerprint: "f",
      outPath: out,
    });
    file.vectors.pop();
    writeFileSync(out, JSON.stringify(file));
    expect(await IndexStore.load(out)).toBeNull();
  });

  it("the answer key is not part of the index", async () => {
    const { env } = setup();
    const store = await ensureIndex(env, { embeddings: new FakeEmbeddings() });
    const blob = JSON.stringify(store.manifest);
    expect(blob).not.toContain("test_questions_all");
    expect(store.chunks.some((c) => /test_questions/i.test(c.docId))).toBe(false);
  });
});
