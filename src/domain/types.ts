/** Team of the caller. It comes ONLY from the API key record (S1). */
export type Team = "hr" | "finance" | "general";

/** Team tag on a document (front matter `team`). */
export type DocTeam = "hr" | "finance" | "all";

/** The authenticated caller. Built by the auth layer, never from user input. */
export interface Principal {
  keyId: string; // the key record's `name`, e.g. "finance_key". Safe to log.
  team: Team;
}

/** Validated front matter plus file info. */
export interface DocMeta {
  docId: string; // front matter `doc_id`, e.g. "hr-salary-bands"
  title: string;
  team: DocTeam;
  date: string; // ISO date "YYYY-MM-DD"
  version: string; // dotted numeric, e.g. "2.0", "3.1"
  status: string; // e.g. "current", "superseded by version 2.0"
  sourcePath: string; // path relative to DOCS_DIR, e.g. "hr_leave_policy_v2.md"
}

export interface SourceDoc extends DocMeta {
  body: string; // Markdown with the front matter removed
  searchable: boolean; // false for superseded versions (set by versioning, T1.2)
}

/** A retrievable unit: one section of one document. */
export interface Chunk {
  chunkId: string; // `${docId}#${sectionId}`; unique in an index
  docId: string;
  title: string;
  team: DocTeam;
  date: string;
  version: string;
  chapter: string | null; // "5. Remote and Hybrid Working" for handbook subsections, else null
  sectionId: string; // slug (see C4)
  sectionTitle: string; // heading text without the leading #'s, e.g. "5.3 Working from Another Location"
  text: string; // context header + "\n\n" + rawText; this is what gets embedded and indexed
  rawText: string; // the section body only; returned by get_document_section
  order: number; // position of the section in its document, starting at 0
}

export interface ScoredChunk {
  chunk: Chunk;
  score: number; // final ranking score: rerank score if available, else the RRF score
  scores: { dense?: number; bm25?: number; rrf: number; rerank?: number };
}

export interface SearchResult {
  chunks: ScoredChunk[]; // sorted by score, highest first; length <= topK
  rerankFallback: boolean; // true if the reranker failed and RRF order was used
}

/** What get_document_section returns. */
export interface SectionView {
  doc_id: string;
  title: string;
  section_id: string;
  section_title: string;
  version: string;
  date: string;
  text: string; // text = chunk.rawText
}

/** One entry of list_sources. */
export interface SourceView {
  doc_id: string;
  title: string;
  version: string;
  date: string;
  sections: { section_id: string; section_title: string }[]; // in document order
}

/** A citation as returned to API clients. */
export interface Citation {
  doc_id: string;
  title: string;
  section: string;
  section_id: string;
  version: string;
}

/** Result type for lookups that may be "not found" (S3). */
export type Lookup<T> = { ok: true; value: T } | { ok: false; error: "NOT_FOUND" };
