import type { RunnableConfig } from "@langchain/core/runnables";
import type { AgentStateType } from "../state.js";
import { getPrincipal, traced, type NodeDeps } from "./common.js";

export const retrieveNode = (deps: NodeDeps) => (state: AgentStateType, config: RunnableConfig) =>
  traced("retrieve", async () => {
    const principal = getPrincipal(config);
    const res = await deps.knowledge.search(principal, state.query, { topK: deps.topK });
    return {
      update: { retrieved: res.chunks, rerankFallback: res.rerankFallback },
      info: {
        count: res.chunks.length,
        top_chunk: res.chunks[0]?.chunk.chunkId ?? "",
        rerank_fallback: res.rerankFallback,
      },
    };
  });
