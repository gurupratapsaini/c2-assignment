import { END, START, StateGraph } from "@langchain/langgraph";
import { MAX_REWRITES } from "./constants.js";
import type { Principal } from "../domain/types.js";
import type { KnowledgeService } from "../knowledge/knowledge-service.js";
import type { Llms } from "./llm.js";
import { generateNode } from "./nodes/generate.js";
import { gradeNode } from "./nodes/grade.js";
import { refuseNode } from "./nodes/refuse.js";
import { retrieveNode } from "./nodes/retrieve.js";
import { rewriteNode } from "./nodes/rewrite.js";
import { routeNode } from "./nodes/route.js";
import { verifyNode } from "./nodes/verify.js";
import type { NodeDeps } from "./nodes/common.js";
import { AgentState, type AgentResult, type AgentStateType, type TraceEvent } from "./state.js";
import type { Logger } from "pino";

export function buildAgent(deps: {
  knowledge: KnowledgeService;
  llms: Llms;
  topK: number;
  threshold: number;
  logger?: Logger;
}) {
  const nodeDeps: NodeDeps = deps;
  return new StateGraph(AgentState)
    .addNode("route", routeNode(nodeDeps))
    .addNode("retrieve", retrieveNode(nodeDeps))
    .addNode("grade", gradeNode(nodeDeps))
    .addNode("rewrite", rewriteNode(nodeDeps))
    .addNode("generate", generateNode(nodeDeps))
    .addNode("verify", verifyNode())
    .addNode("refuse", refuseNode())
    .addEdge(START, "route")
    .addConditionalEdges(
      "route",
      (s: AgentStateType) => (s.routeDecision === "knowledge" ? "retrieve" : "refuse"),
      ["retrieve", "refuse"],
    )
    .addEdge("retrieve", "grade")
    .addConditionalEdges(
      "grade",
      (s: AgentStateType) => {
        if (s.relevant.length > 0) return "generate";
        return s.rewrites < MAX_REWRITES ? "rewrite" : "refuse";
      },
      ["generate", "rewrite", "refuse"],
    )
    .addEdge("rewrite", "retrieve")
    .addConditionalEdges("generate", (s: AgentStateType) => (s.draft ? "verify" : "refuse"), [
      "verify",
      "refuse",
    ])
    .addConditionalEdges("verify", (s: AgentStateType) => (s.result ? END : "refuse"), [
      END,
      "refuse",
    ])
    .addEdge("refuse", END)
    .compile();
}

export type Agent = ReturnType<typeof buildAgent>;

export interface AgentRun extends AgentResult {
  rewrites: number;
  rerankFallback: boolean;
  docIds: string[];
  trace: TraceEvent[];
}

export async function runAgent(
  agent: Agent,
  principal: Principal,
  question: string,
  opts: { requestId?: string; signal?: AbortSignal } = {},
): Promise<AgentRun> {
  const out = await agent.invoke(
    {
      question,
      query: question,
      routeDecision: null,
      rewrites: 0,
      retrieved: [],
      rerankFallback: false,
      relevant: [],
      draft: null,
      result: null,
    },
    {
      configurable: { principal, request_id: opts.requestId },
      recursionLimit: 12,
      signal: opts.signal,
    },
  );
  const result: AgentResult = out.result ?? { status: "refused", answer: "", citations: [] };
  return {
    ...result,
    rewrites: out.rewrites,
    rerankFallback: out.rerankFallback,
    docIds: [...new Set(result.citations.map((c) => c.doc_id))],
    trace: out.trace,
  };
}

/** What the API needs from the agent; tests can supply a fake. */
export interface AskAgent {
  run(
    principal: Principal,
    question: string,
    opts?: { requestId?: string; signal?: AbortSignal },
  ): Promise<AgentRun>;
}

export function createAskAgent(agent: Agent): AskAgent {
  return { run: (principal, question, opts) => runAgent(agent, principal, question, opts) };
}
