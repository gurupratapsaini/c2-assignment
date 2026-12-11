import { invokeJson } from "../json.js";
import { GENERATE_FALLBACK, GenerateSchema, generatePrompt } from "../prompts.js";
import type { AgentStateType } from "../state.js";
import { traced, type NodeDeps } from "./common.js";

export const generateNode = (deps: NodeDeps) => (state: AgentStateType) =>
  traced("generate", async () => {
    const { value } = await invokeJson(
      deps.llms.main,
      generatePrompt(state.question, state.relevant),
      GenerateSchema,
      GENERATE_FALLBACK,
      { label: "generate", logger: deps.logger },
    );
    const draft = value.can_answer ? { answer: value.answer, citations: value.citations } : null;
    return { update: { draft }, info: { can_answer: value.can_answer } };
  });
