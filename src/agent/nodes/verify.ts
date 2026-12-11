import type { Citation } from "../../domain/types.js";
import type { AgentResult, AgentStateType } from "../state.js";
import { traced } from "./common.js";

const PROSE_REFUSAL =
  /\bI (do not|don't) know\b|\bnot (mentioned|covered|stated) in the (provided )?documents\b/i;

type Out = {
  update: { result: AgentResult | null };
  info: { passed: boolean; reason?: string; citations?: number };
};

/** Code check: the answer is non-empty and every citation is a chunk we actually retrieved. */
export const verifyNode = () => (state: AgentStateType) =>
  traced("verify", async (): Promise<Out> => {
    const draft = state.draft;
    const fail = (reason: string): Out => ({
      update: { result: null },
      info: { passed: false, reason },
    });
    if (!draft) return fail("no_draft");

    const answer = draft.answer.trim();
    if (answer.length < 1 || answer.length > 2000) return fail("answer_length");

    const ids = [...new Set(draft.citations)];
    if (ids.length === 0) return fail("no_citations");
    const byId = new Map(state.relevant.map((c) => [c.chunk.chunkId, c.chunk] as const));
    // Citations outside the relevant set fail the whole answer; we don't silently drop them.
    if (!ids.every((id) => byId.has(id))) return fail("invalid_citation");

    if (PROSE_REFUSAL.test(answer) && answer.length < 200) return fail("prose_refusal");

    const citations: Citation[] = ids.map((id) => {
      const c = byId.get(id)!;
      return {
        doc_id: c.docId,
        title: c.title,
        section: c.sectionTitle,
        section_id: c.sectionId,
        version: c.version,
      };
    });
    return {
      update: { result: { status: "answered" as const, answer, citations } },
      info: { passed: true, citations: citations.length },
    };
  });
