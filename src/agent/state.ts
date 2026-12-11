import { Annotation } from "@langchain/langgraph";
import type { Citation, ScoredChunk } from "../domain/types.js";

export interface AgentResult {
  status: "answered" | "refused";
  answer: string; // REFUSAL when refused
  citations: Citation[]; // [] when refused
}

/** Ids and counts only, never text. */
export type TraceEvent = {
  node: string;
  ms: number;
  info?: Record<string, string | number | boolean>;
};

// The Principal is NOT in the state: nodes read it from `config.configurable.principal`.
export const AgentState = Annotation.Root({
  question: Annotation<string>,
  query: Annotation<string>, // current search query (the question, then a rewrite)
  // Not named "route": LangGraph forbids a state key named like a node.
  routeDecision: Annotation<"knowledge" | "other" | null>,
  rewrites: Annotation<number>,
  retrieved: Annotation<ScoredChunk[]>,
  rerankFallback: Annotation<boolean>,
  relevant: Annotation<ScoredChunk[]>,
  draft: Annotation<{ answer: string; citations: string[] } | null>,
  result: Annotation<AgentResult | null>,
  trace: Annotation<TraceEvent[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
});

export type AgentStateType = typeof AgentState.State;
