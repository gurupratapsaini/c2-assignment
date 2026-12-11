export const REFUSAL = "I don't know. I couldn't find an answer in the documents available to you.";
export const NOT_FOUND_MESSAGE = "No matching document or section was found.";
export const UNAUTHORIZED_BODY = { error: "unauthorized" } as const;

export const QUESTION_MAX_CHARS = 1000;
export const QUERY_LOG_MAX_CHARS = 500;
export const TOP_K_MIN = 1;
export const TOP_K_MAX = 10;
export const RRF_K = 60;
export const CANDIDATES_PER_RETRIEVER = 20; // dense top-N and BM25 top-N
export const RERANK_CANDIDATES = 20; // fused top-N sent to the reranker
export const MAX_REWRITES = 1;
