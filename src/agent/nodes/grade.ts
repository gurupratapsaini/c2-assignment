import { invokeJson } from "../json.js";
import { GRADE_FALLBACK, GradeSchema, gradePrompt } from "../prompts.js";
import type { AgentStateType } from "../state.js";
import { traced, type NodeDeps } from "./common.js";

export const gradeNode = (deps: NodeDeps) => (state: AgentStateType) =>
  traced("grade", async () => {
    // 1) Score filter (skipped when the reranker failed: its scores are RRF, not relevance).
    const candidates = state.rerankFallback
      ? state.retrieved
      : state.retrieved.filter((c) => c.score >= deps.threshold);
    if (candidates.length === 0) {
      return { update: { relevant: [] }, info: { candidates: 0, relevant: 0 } };
    }
    // 2) Ask the grader which chunks actually answer the question.
    const { value } = await invokeJson(
      deps.llms.grader,
      gradePrompt(state.question, candidates),
      GradeSchema,
      GRADE_FALLBACK,
      { label: "grade", logger: deps.logger },
    );
    const byId = new Map(candidates.map((c) => [c.chunk.chunkId, c] as const));
    const seen = new Set<string>();
    const relevant = value.relevant.flatMap((id) => {
      const c = byId.get(id);
      if (!c || seen.has(id)) return []; // ids that aren't in the input are dropped
      seen.add(id);
      return [c];
    });
    return {
      update: { relevant },
      info: { candidates: candidates.length, relevant: relevant.length },
    };
  });
