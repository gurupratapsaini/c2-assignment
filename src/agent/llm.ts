import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatOpenAI } from "@langchain/openai";

export interface LlmConfig {
  model: string;
  graderModel: string;
  apiKey: string;
  baseURL: string;
  temperature: number;
  timeoutMs: number;
  maxRetries: number;
  appUrl: string;
  appTitle: string;
}

export interface Llms {
  main: BaseChatModel;
  grader: BaseChatModel;
}

export class LlmUnavailableError extends Error {
  constructor(public code: "llm_timeout" | "llm_rate_limited" | "llm_upstream") {
    super(`LLM unavailable: ${code}`);
    this.name = "LlmUnavailableError";
  }
}

/** Map whatever is left after the client's own retries to an LlmUnavailableError. */
export function toLlmUnavailable(e: unknown): LlmUnavailableError {
  if (e instanceof LlmUnavailableError) return e;
  const err = e as { status?: number; name?: string; code?: string; message?: string } | undefined;
  const msg = String(err?.message ?? "");
  if (err?.status === 429 || /\b429\b/.test(msg))
    return new LlmUnavailableError("llm_rate_limited");
  if (
    err?.name === "TimeoutError" ||
    err?.name === "APIConnectionTimeoutError" ||
    /timed? ?out/i.test(msg)
  ) {
    return new LlmUnavailableError("llm_timeout");
  }
  return new LlmUnavailableError("llm_upstream");
}

/** Wraps `invoke` so provider failures surface as LlmUnavailableError. */
function guard(model: ChatOpenAI): BaseChatModel {
  const original = model.invoke.bind(model);
  model.invoke = (async (...args: Parameters<typeof original>) => {
    try {
      return await original(...args);
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") throw e;
      throw toLlmUnavailable(e);
    }
  }) as typeof model.invoke;
  return model;
}

export function createLlms(cfg: LlmConfig): Llms {
  const make = (model: string) =>
    guard(
      new ChatOpenAI({
        model,
        temperature: cfg.temperature,
        apiKey: cfg.apiKey,
        timeout: cfg.timeoutMs,
        maxRetries: cfg.maxRetries,
        configuration: {
          baseURL: cfg.baseURL,
          defaultHeaders: { "HTTP-Referer": cfg.appUrl, "X-Title": cfg.appTitle },
        },
      }),
    );
  const main = make(cfg.model);
  const grader = cfg.graderModel === cfg.model ? main : make(cfg.graderModel);
  return { main, grader };
}
