const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "can",
  "do",
  "does",
  "for",
  "from",
  "has",
  "have",
  "how",
  "i",
  "if",
  "in",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "that",
  "the",
  "their",
  "there",
  "this",
  "to",
  "was",
  "what",
  "when",
  "which",
  "who",
  "will",
  "with",
  "you",
  "your",
]);

/**
 * Lowercase (NFKC), keep numbers whole (`5000`, `5.3`), strip thousand separators (`90,000` becomes
 * `90000`), drop a trailing `'s` and a small stopword list.
 */
export function tokenize(text: string): string[] {
  const normalised = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .replace(/['\u2019]s\b/g, "");
  const tokens = normalised.match(/\d+(?:\.\d+)+|[\p{L}\p{N}]+/gu) ?? [];
  return tokens.filter((t) => !STOPWORDS.has(t));
}

export interface Bm25Snapshot {
  k1: number;
  b: number;
  ids: string[];
  lengths: number[];
  tf: Record<string, number>[];
  df: Record<string, number>;
}

export class Bm25Index {
  private readonly avgLen: number;

  private constructor(private readonly s: Bm25Snapshot) {
    this.avgLen =
      s.lengths.length === 0 ? 0 : s.lengths.reduce((a, b) => a + b, 0) / s.lengths.length;
  }

  static build(
    docs: { id: string; text: string }[],
    opts: { k1?: number; b?: number } = {},
  ): Bm25Index {
    const snapshot: Bm25Snapshot = {
      k1: opts.k1 ?? 1.2,
      b: opts.b ?? 0.75,
      ids: [],
      lengths: [],
      tf: [],
      df: {},
    };
    for (const d of docs) {
      const tokens = tokenize(d.text);
      const tf: Record<string, number> = Object.create(null) as Record<string, number>;
      for (const t of tokens) tf[t] = (tf[t] ?? 0) + 1;
      for (const t of Object.keys(tf)) snapshot.df[t] = (snapshot.df[t] ?? 0) + 1;
      snapshot.ids.push(d.id);
      snapshot.lengths.push(tokens.length);
      snapshot.tf.push({ ...tf });
    }
    return new Bm25Index(snapshot);
  }

  /** Scores one document for the query terms. Only called for documents that pass the filter. */
  protected scoreDoc(i: number, terms: string[]): number {
    const { k1, b, df, tf, lengths, ids } = this.s;
    const n = ids.length;
    const docTf = tf[i] ?? {};
    const len = lengths[i] ?? 0;
    let score = 0;
    for (const t of terms) {
      const f = docTf[t];
      if (!f) continue;
      const d = df[t] ?? 0;
      const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
      const norm = 1 - b + b * (this.avgLen === 0 ? 0 : len / this.avgLen);
      score += (idf * (f * (k1 + 1))) / (f + k1 * norm);
    }
    return score;
  }

  /** The filter is applied before scoring, so filtered-out documents are never scored. */
  search(
    query: string,
    topN: number,
    filter?: (id: string) => boolean,
  ): { id: string; score: number }[] {
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) return [];
    const results: { id: string; score: number }[] = [];
    for (let i = 0; i < this.s.ids.length; i++) {
      const id = this.s.ids[i] as string;
      if (filter && !filter(id)) continue;
      const score = this.scoreDoc(i, terms);
      if (score > 0) results.push({ id, score });
    }
    results.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return results.slice(0, topN);
  }

  toJSON(): Bm25Snapshot {
    return this.s;
  }

  static fromJSON(s: Bm25Snapshot): Bm25Index {
    return new Bm25Index(s);
  }
}
