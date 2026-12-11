import { Embeddings } from "@langchain/core/embeddings";

export interface EmbeddingsConfig {
  provider: "openrouter" | "local";
  model: string;
  apiKey?: string;
  baseURL: string;
  batchSize: number;
  queryPrefix: string;
  docPrefix: string;
  maxRetries: number;
}

export class EmbeddingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingsError";
  }
}

export function embeddingsFingerprint(cfg: EmbeddingsConfig): string {
  return `${cfg.provider}:${cfg.model}:q=${cfg.queryPrefix}:d=${cfg.docPrefix}`;
}

export function l2Normalize(v: number[]): number[] {
  let sum = 0;
  for (const x of v) sum += x * x;
  const norm = Math.sqrt(sum);
  return norm === 0 ? v : v.map((x) => x / norm);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exponential backoff: 500 ms x 2^n plus jitter. */
export const backoffMs = (attempt: number) => 500 * 2 ** attempt + Math.floor(Math.random() * 250);

/** `fetch` that retries 429 and 5xx responses (and network errors) with backoff. */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  opts: {
    maxRetries: number;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    sleepImpl?: (ms: number) => Promise<unknown>;
  },
): Promise<Response> {
  const doFetch = opts.fetchImpl ?? fetch;
  const wait = opts.sleepImpl ?? sleep;
  let lastStatus = 0;
  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    try {
      const res = await doFetch(url, {
        ...init,
        signal: opts.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : undefined,
      });
      if (res.status !== 429 && res.status < 500) return res;
      lastStatus = res.status;
    } catch {
      lastStatus = 0; // network error or timeout: retry
    }
    if (attempt < opts.maxRetries) await wait(backoffMs(attempt));
  }
  const err = new Error(lastStatus ? `upstream status ${lastStatus}` : "network error");
  (err as Error & { status?: number }).status = lastStatus;
  throw err;
}

export class OpenRouterEmbeddings extends Embeddings {
  constructor(
    private readonly cfg: EmbeddingsConfig,
    private readonly deps: {
      fetchImpl?: typeof fetch;
      sleepImpl?: (ms: number) => Promise<unknown>;
    } = {},
  ) {
    super({});
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += this.cfg.batchSize) {
      out.push(...(await this.embedBatch(texts.slice(i, i + this.cfg.batchSize))));
    }
    return out;
  }

  async embedQuery(text: string): Promise<number[]> {
    const [v] = await this.embedBatch([text]);
    if (!v) throw new EmbeddingsError("embeddings response was empty");
    return v;
  }

  private async embedBatch(input: string[]): Promise<number[][]> {
    if (input.length === 0) return [];
    let res: Response;
    try {
      res = await fetchWithRetry(
        `${this.cfg.baseURL}/embeddings`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.cfg.apiKey ?? ""}`,
          },
          body: JSON.stringify({ model: this.cfg.model, input, encoding_format: "float" }),
        },
        { maxRetries: this.cfg.maxRetries, timeoutMs: 60000, ...this.deps },
      );
    } catch (e) {
      throw new EmbeddingsError(`embeddings request failed: ${(e as Error).message}`);
    }
    if (!res.ok) throw new EmbeddingsError(`embeddings request failed with status ${res.status}`);
    const json = (await res.json()) as { data?: { index?: number; embedding?: number[] }[] };
    const data = json.data;
    if (!Array.isArray(data) || data.length !== input.length) {
      throw new EmbeddingsError("embeddings response had an unexpected shape");
    }
    const sorted = [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return sorted.map((d) => {
      if (!Array.isArray(d.embedding))
        throw new EmbeddingsError("embeddings response had no vector");
      return d.embedding;
    });
  }
}

type FeatureExtractor = (
  text: string | string[],
  opts: { pooling: string; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

/** transformers.js `feature-extraction` pipeline, loaded on first use. */
export class LocalEmbeddings extends Embeddings {
  private pipe: Promise<FeatureExtractor> | undefined;

  constructor(private readonly model: string) {
    super({});
  }

  private load(): Promise<FeatureExtractor> {
    this.pipe ??= (async () => {
      const moduleName = "@huggingface/transformers";
      let mod: { pipeline: (task: string, model: string) => Promise<FeatureExtractor> };
      try {
        mod = (await import(moduleName)) as typeof mod;
      } catch {
        throw new EmbeddingsError(
          "EMBEDDINGS_PROVIDER=local needs the optional package: npm install @huggingface/transformers",
        );
      }
      return mod.pipeline("feature-extraction", this.model);
    })();
    return this.pipe;
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    const pipe = await this.load();
    const out: number[][] = [];
    for (const t of texts)
      out.push(...(await pipe(t, { pooling: "mean", normalize: true })).tolist());
    return out;
  }

  async embedQuery(text: string): Promise<number[]> {
    const [v] = await this.embedDocuments([text]);
    if (!v) throw new EmbeddingsError("local embeddings returned nothing");
    return v;
  }
}

/** Applies document / query prefixes and L2-normalises every vector (cosine = dot product). */
export class PrefixedEmbeddings extends Embeddings {
  constructor(
    private readonly inner: Embeddings,
    private readonly queryPrefix: string,
    private readonly docPrefix: string,
  ) {
    super({});
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    const vectors = await this.inner.embedDocuments(texts.map((t) => this.docPrefix + t));
    return vectors.map(l2Normalize);
  }

  async embedQuery(text: string): Promise<number[]> {
    return l2Normalize(await this.inner.embedQuery(this.queryPrefix + text));
  }
}

export function createEmbeddings(
  cfg: EmbeddingsConfig,
  deps: { fetchImpl?: typeof fetch; sleepImpl?: (ms: number) => Promise<unknown> } = {},
): Embeddings {
  const inner =
    cfg.provider === "local" ? new LocalEmbeddings(cfg.model) : new OpenRouterEmbeddings(cfg, deps);
  return new PrefixedEmbeddings(inner, cfg.queryPrefix, cfg.docPrefix);
}
