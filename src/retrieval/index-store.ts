import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Chunk, DocMeta } from "../domain/types.js";
import type { ChunkStrategy } from "../ingest/chunker.js";
import { Bm25Index, type Bm25Snapshot } from "./bm25.js";

export interface IndexManifest {
  builtAt: string;
  chunkStrategy: ChunkStrategy;
  embeddings: { fingerprint: string; dim: number };
  docsHash: string;
  docs: (DocMeta & { searchable: boolean; chunkCount: number })[];
}

export interface IndexFile {
  schemaVersion: 1;
  manifest: IndexManifest;
  chunks: Chunk[];
  vectors: number[][];
  bm25: Bm25Snapshot;
}

const IndexFileSchema = z.object({
  schemaVersion: z.literal(1),
  manifest: z.object({
    builtAt: z.string(),
    chunkStrategy: z.enum(["subsection", "chapter"]),
    embeddings: z.object({ fingerprint: z.string(), dim: z.number().int().nonnegative() }),
    docsHash: z.string(),
    docs: z.array(z.looseObject({})),
  }),
  chunks: z.array(z.looseObject({ chunkId: z.string(), team: z.enum(["hr", "finance", "all"]) })),
  vectors: z.array(z.array(z.number())),
  bm25: z.looseObject({}),
});

export class IndexStore {
  readonly bm25: Bm25Index;
  private readonly vectorCache: (Float32Array | undefined)[];

  private constructor(
    readonly manifest: IndexManifest,
    readonly chunks: readonly Chunk[],
    private readonly rawVectors: number[][],
    bm25: Bm25Snapshot,
  ) {
    this.bm25 = Bm25Index.fromJSON(bm25);
    this.vectorCache = new Array<Float32Array | undefined>(chunks.length).fill(undefined);
  }

  /** Null if the file is missing, unreadable, or its shape is wrong. */
  static async load(path: string): Promise<IndexStore | null> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      return null;
    }
    try {
      return IndexStore.fromFile(JSON.parse(text));
    } catch {
      return null;
    }
  }

  static fromFile(data: unknown): IndexStore | null {
    const parsed = IndexFileSchema.safeParse(data);
    if (!parsed.success) return null;
    const file = data as IndexFile;
    const { chunks, vectors, manifest } = file;
    if (vectors.length !== chunks.length) return null;
    if (vectors.some((v) => v.length !== manifest.embeddings.dim)) return null;
    return new IndexStore(manifest, chunks, vectors, file.bm25);
  }

  vector(i: number): Float32Array {
    let v = this.vectorCache[i];
    if (!v) {
      const raw = this.rawVectors[i];
      if (!raw) throw new RangeError(`no vector at index ${i}`);
      v = Float32Array.from(raw);
      this.vectorCache[i] = v;
    }
    return v;
  }

  isStale(expected: {
    fingerprint: string;
    chunkStrategy: ChunkStrategy;
    docsHash: string;
  }): boolean {
    return (
      this.manifest.embeddings.fingerprint !== expected.fingerprint ||
      this.manifest.chunkStrategy !== expected.chunkStrategy ||
      this.manifest.docsHash !== expected.docsHash
    );
  }
}
