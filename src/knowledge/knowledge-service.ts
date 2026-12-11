import type { Logger } from "pino";
import { allowedDocTeams, canSee } from "../config/policy.js";
import { QUESTION_MAX_CHARS, TOP_K_MAX, TOP_K_MIN } from "../domain/constants.js";
import type {
  Lookup,
  Principal,
  SearchResult,
  SectionView,
  SourceView,
  Team,
} from "../domain/types.js";
import type { HybridRetriever } from "../retrieval/hybrid.js";
import type { IndexStore } from "../retrieval/index-store.js";

export class InvalidInputError extends Error {
  constructor(public field: string) {
    super(`invalid input: ${field}`);
    this.name = "InvalidInputError";
  }
}

const ID_FORMAT = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const TEAMS: Team[] = ["hr", "finance", "general"];

interface TeamView {
  sections: Map<string, SectionView>;
  sources: SourceView[];
}

/**
 * The only place where retrieval and the access policy meet. Every method works on the caller's
 * team-filtered view, so a restricted document is indistinguishable from a missing one.
 */
export class KnowledgeService {
  private readonly views: Record<Team, TeamView>;
  private readonly minNotFoundLatencyMs: number;

  constructor(
    private readonly deps: {
      store: IndexStore;
      retriever: HybridRetriever;
      minNotFoundLatencyMs?: number;
      defaultTopK?: number;
      logger?: Logger;
    },
  ) {
    this.minNotFoundLatencyMs = deps.minNotFoundLatencyMs ?? 0;
    this.views = Object.fromEntries(TEAMS.map((t) => [t, this.buildView(t)])) as Record<
      Team,
      TeamView
    >;
  }

  private buildView(team: Team): TeamView {
    const sections = new Map<string, SectionView>();
    const docs = new Map<string, SourceView>();
    for (const c of this.deps.store.chunks) {
      if (!canSee(team, c.team)) continue;
      sections.set(c.chunkId, {
        doc_id: c.docId,
        title: c.title,
        section_id: c.sectionId,
        section_title: c.sectionTitle,
        version: c.version,
        date: c.date,
        text: c.rawText,
      });
      let doc = docs.get(c.docId);
      if (!doc) {
        doc = { doc_id: c.docId, title: c.title, version: c.version, date: c.date, sections: [] };
        docs.set(c.docId, doc);
      }
      doc.sections.push({ section_id: c.sectionId, section_title: c.sectionTitle });
    }
    const sources = [...docs.values()].sort(
      (a, b) => a.title.localeCompare(b.title) || a.doc_id.localeCompare(b.doc_id),
    );
    return { sections, sources };
  }

  async search(p: Principal, query: string, opts: { topK?: number } = {}): Promise<SearchResult> {
    const q = typeof query === "string" ? query.trim() : "";
    if (q.length < 1 || q.length > QUESTION_MAX_CHARS) throw new InvalidInputError("query");
    const topK = opts.topK ?? this.deps.defaultTopK ?? 5;
    if (!Number.isInteger(topK) || topK < TOP_K_MIN || topK > TOP_K_MAX) {
      throw new InvalidInputError("top_k");
    }
    const result = await this.deps.retriever.retrieve(q, allowedDocTeams(p.team), topK);

    // Defence in depth: the retriever already filtered by team; drop (and report) anything else.
    const visible = result.chunks.filter((c) => canSee(p.team, c.chunk.team));
    if (visible.length !== result.chunks.length) {
      this.deps.logger?.error(
        { event: "policy_violation", team: p.team, dropped: result.chunks.length - visible.length },
        "retriever returned chunks the principal may not see",
      );
    }
    return { chunks: visible, rerankFallback: result.rerankFallback };
  }

  async getSection(p: Principal, docId: string, sectionId: string): Promise<Lookup<SectionView>> {
    const started = Date.now();
    let result: Lookup<SectionView> = { ok: false, error: "NOT_FOUND" };
    // Bad formats count as a miss, so probing with odd ids looks like any other miss.
    if (
      typeof docId === "string" &&
      typeof sectionId === "string" &&
      docId.length <= 200 &&
      sectionId.length <= 200 &&
      ID_FORMAT.test(docId) &&
      ID_FORMAT.test(sectionId)
    ) {
      // Missing and forbidden share this one lookup in the caller's own view.
      const view = this.views[p.team as Team] as TeamView | undefined;
      const found = view?.sections.get(`${docId}#${sectionId}`);
      if (found) result = { ok: true, value: { ...found } };
    }
    if (!result.ok && this.minNotFoundLatencyMs > 0) {
      const remaining = this.minNotFoundLatencyMs - (Date.now() - started);
      if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
    }
    return result;
  }

  listSources(p: Principal): SourceView[] {
    const view = this.views[p.team as Team] as TeamView | undefined;
    return view ? structuredClone(view.sources) : [];
  }
}
