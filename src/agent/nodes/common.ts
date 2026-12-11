import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { RunnableConfig } from "@langchain/core/runnables";
import type { Logger } from "pino";
import type { KnowledgeService } from "../../knowledge/knowledge-service.js";
import type { Principal } from "../../domain/types.js";
import type { TraceEvent } from "../state.js";

export interface NodeDeps {
  knowledge: KnowledgeService;
  llms: { main: BaseChatModel; grader: BaseChatModel };
  topK: number;
  threshold: number;
  logger?: Logger;
}

/** Fail closed: no principal, no run. */
export function getPrincipal(config: RunnableConfig | undefined): Principal {
  const p = config?.configurable?.principal as Principal | undefined;
  if (!p || typeof p.team !== "string" || typeof p.keyId !== "string") {
    throw new Error("agent invoked without a principal");
  }
  return p;
}

/** Runs a node body and returns its update plus one trace event. */
export async function traced<T extends object>(
  node: string,
  body: () => Promise<{ update: T; info?: TraceEvent["info"] }>,
): Promise<T & { trace: TraceEvent[] }> {
  const started = Date.now();
  const { update, info } = await body();
  const event: TraceEvent = { node, ms: Date.now() - started };
  if (info) event.info = info;
  return { ...update, trace: [event] };
}
