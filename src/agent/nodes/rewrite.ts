import { invokeJson } from "../json.js";
import { RewriteSchema, rewritePrompt } from "../prompts.js";
import type { AgentStateType } from "../state.js";
import { traced, type NodeDeps } from "./common.js";

export const rewriteNode = (deps: NodeDeps) => (state: AgentStateType) =>
  traced("rewrite", async () => {
    const { value } = await invokeJson(
      deps.llms.grader,
      rewritePrompt(state.question),
      RewriteSchema,
      { query: state.question },
      { label: "rewrite", logger: deps.logger },
    );
    // Even if the query is unchanged, the rewrite still counts.
    return {
      update: { query: value.query, rewrites: state.rewrites + 1 },
      info: { rewrites: state.rewrites + 1 },
    };
  });
