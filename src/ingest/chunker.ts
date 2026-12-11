import type { Chunk, SourceDoc } from "../domain/types.js";

export type ChunkStrategy = "subsection" | "chapter";

export function slugify(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

interface RawSection {
  level: 2 | 3;
  title: string;
  lines: string[];
}

/** Split a Markdown body into `##` / `###` sections, ignoring headings inside fenced code. */
function parseSections(body: string): RawSection[] {
  const sections: RawSection[] = [];
  let current: RawSection | null = null;
  let fence: string | null = null;

  for (const line of body.split("\n")) {
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
    if (fenceMatch && fenceMatch[1]) {
      const marker = fenceMatch[1].charAt(0);
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
    }
    if (fence === null) {
      const h = /^(##|###)\s+(.+?)\s*#*\s*$/.exec(line);
      if (h && h[1] && h[2]) {
        current = { level: h[1].length === 2 ? 2 : 3, title: h[2].trim(), lines: [] };
        sections.push(current);
        continue;
      }
    }
    if (current) current.lines.push(line);
    // Text before the first `##` (including the `#` title) is skipped.
  }
  return sections;
}

interface Draft {
  sectionTitle: string;
  chapter: string | null;
  rawText: string;
}

function toDrafts(sections: RawSection[], strategy: ChunkStrategy): Draft[] {
  const drafts: Draft[] = [];
  // Group `###` sections under their `##` chapter.
  const chapters: { chapter: RawSection; subs: RawSection[] }[] = [];
  for (const s of sections) {
    if (s.level === 2) chapters.push({ chapter: s, subs: [] });
    else chapters[chapters.length - 1]?.subs.push(s);
    // A `###` before any `##` is dropped, like any text before the first `##`.
  }

  for (const { chapter, subs } of chapters) {
    const intro = chapter.lines.join("\n").trim();
    if (strategy === "chapter") {
      const parts = [intro];
      for (const sub of subs) parts.push(`### ${sub.title}\n\n${sub.lines.join("\n").trim()}`);
      drafts.push({
        sectionTitle: chapter.title,
        chapter: null,
        rawText: parts.filter((p) => p.length > 0).join("\n\n"),
      });
    } else if (subs.length === 0) {
      drafts.push({ sectionTitle: chapter.title, chapter: null, rawText: intro });
    } else {
      if (intro.length > 0)
        drafts.push({ sectionTitle: chapter.title, chapter: null, rawText: intro });
      for (const sub of subs) {
        drafts.push({
          sectionTitle: sub.title,
          chapter: chapter.title,
          rawText: sub.lines.join("\n").trim(),
        });
      }
    }
  }
  return drafts.filter((d) => d.rawText.length > 0);
}

export function chunkDoc(doc: SourceDoc, strategy: ChunkStrategy): Chunk[] {
  const drafts = toDrafts(parseSections(doc.body), strategy);
  const used = new Map<string, number>();
  return drafts.map((d, order) => {
    const base = slugify(d.sectionTitle);
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    const sectionId = n === 1 ? base : `${base}-${n}`;
    const header = [doc.title, d.chapter, d.sectionTitle].filter((p) => p !== null).join(" > ");
    return {
      chunkId: `${doc.docId}#${sectionId}`,
      docId: doc.docId,
      title: doc.title,
      team: doc.team,
      date: doc.date,
      version: doc.version,
      chapter: d.chapter,
      sectionId,
      sectionTitle: d.sectionTitle,
      text: `${header}\n\n${d.rawText}`,
      rawText: d.rawText,
      order,
    };
  });
}

/** Chunks of searchable docs only. */
export function chunkDocs(docs: SourceDoc[], strategy: ChunkStrategy): Chunk[] {
  return docs.filter((d) => d.searchable).flatMap((d) => chunkDoc(d, strategy));
}
