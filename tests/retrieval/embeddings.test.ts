import { describe, expect, it, vi } from "vitest";
import {
  createEmbeddings,
  embeddingsFingerprint,
  EmbeddingsError,
  type EmbeddingsConfig,
} from "../../src/retrieval/embeddings.js";

const cfg: EmbeddingsConfig = {
  provider: "openrouter",
  model: "m/embed",
  apiKey: "sk-or-secret-key",
  baseURL: "https://example.test/api/v1",
  batchSize: 2,
  queryPrefix: "query: ",
  docPrefix: "passage: ",
  maxRetries: 2,
};

const ok = (vectors: number[][]) =>
  new Response(
    JSON.stringify({ data: vectors.map((embedding, index) => ({ index, embedding })) }),
    {
      status: 200,
    },
  );
const noSleep = async () => undefined;

describe("embeddings", () => {
  it("applies prefixes, batches, and normalises vectors", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { input: string[]; encoding_format: string };
      expect(body.encoding_format).toBe("float");
      return ok(body.input.map(() => [3, 4]));
    });
    const emb = createEmbeddings(cfg, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleepImpl: noSleep,
    });
    const docs = await emb.embedDocuments(["a", "b", "c"]);
    expect(fetchImpl).toHaveBeenCalledTimes(2); // batches of 2
    const firstBody = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)) as { input: string[] };
    expect(firstBody.input).toEqual(["passage: a", "passage: b"]);
    expect(docs[0]).toEqual([0.6, 0.8]);
    const q = await emb.embedQuery("hello");
    const lastBody = JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body)) as {
      input: string[];
    };
    expect(lastBody.input).toEqual(["query: hello"]);
    expect(Math.hypot(...q)).toBeCloseTo(1);
  });

  it("retries a 429 and then succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 429 }))
      .mockResolvedValueOnce(ok([[1, 0]]));
    const emb = createEmbeddings(cfg, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleepImpl: noSleep,
    });
    expect(await emb.embedQuery("x")).toEqual([1, 0]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("a 401 fails at once with an error that does not contain the key", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 401 }));
    const emb = createEmbeddings(cfg, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleepImpl: noSleep,
    });
    await expect(emb.embedQuery("x")).rejects.toThrow(EmbeddingsError);
    await expect(emb.embedQuery("x")).rejects.not.toThrow(/sk-or-secret-key/);
    expect(fetchImpl).toHaveBeenCalledTimes(2); // one call per attempt above, no retries
  });

  it("gives up on persistent 5xx after maxRetries", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 503 }));
    const emb = createEmbeddings(cfg, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleepImpl: noSleep,
    });
    await expect(emb.embedQuery("x")).rejects.toThrow(EmbeddingsError);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("fingerprint covers provider, model and prefixes", () => {
    expect(embeddingsFingerprint(cfg)).toBe("openrouter:m/embed:q=query: :d=passage: ");
  });
});
