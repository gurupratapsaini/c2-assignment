import type { SourceDoc } from "../domain/types.js";

/** Numeric, segment by segment: "1.10" > "1.9" and "2" equals "2.0". */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export function isSuperseded(status: string): boolean {
  return /^superseded\b/i.test(status.trim());
}

/** Returns the same docs with `searchable` set: one per doc_id, the latest non-superseded version. */
export function selectVersions(docs: SourceDoc[]): SourceDoc[] {
  const groups = new Map<string, SourceDoc[]>();
  for (const d of docs) {
    const g = groups.get(d.docId);
    if (g) g.push(d);
    else groups.set(d.docId, [d]);
  }

  const winners = new Set<SourceDoc>();
  for (const group of groups.values()) {
    const current = group.filter((d) => !isSuperseded(d.status));
    const candidates = current.length > 0 ? current : group;
    const sorted = [...candidates].sort(
      (x, y) =>
        compareVersions(y.version, x.version) ||
        y.date.localeCompare(x.date) ||
        y.sourcePath.localeCompare(x.sourcePath),
    );
    const winner = sorted[0];
    if (winner) winners.add(winner);
  }
  return docs.map((d) => ({ ...d, searchable: winners.has(d) }));
}
