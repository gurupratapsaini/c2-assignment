import { describe, expect, it } from "vitest";
import { ConfigError, loadEnv } from "../../src/config/env.js";

describe("loadEnv", () => {
  it("E1: applies defaults when only the API key is set", () => {
    const env = loadEnv({ OPENROUTER_API_KEY: "k" });
    expect(env.LLM_MODEL).toBe("nvidia/nemotron-3.5-super-vl:free");
    expect(env.LLM_GRADER_MODEL).toBe(env.LLM_MODEL);
    expect(env.RERANKER).toBe("openrouter");
    expect(env.RETRIEVAL_TOP_K).toBe(5);
    expect(env.PORT).toBe(8080);
    expect(env.CHUNK_STRATEGY).toBe("subsection");
    expect(env.EMBEDDINGS_MODEL).toBe("nvidia/nemotron-3.5-embed-8b:free");
  });

  it("E2: rejects a bad RERANKER", () => {
    expect(() => loadEnv({ OPENROUTER_API_KEY: "k", RERANKER: "foo" })).toThrow(/RERANKER/);
  });

  it("E3: requires OPENROUTER_API_KEY", () => {
    expect(() => loadEnv({})).toThrow(ConfigError);
    expect(() => loadEnv({})).toThrow(/OPENROUTER_API_KEY/);
  });

  it("E4: validates ranges", () => {
    expect(() => loadEnv({ OPENROUTER_API_KEY: "k", RETRIEVAL_TOP_K: "11" })).toThrow(ConfigError);
  });

  it("E5: never puts values in the error message", () => {
    try {
      loadEnv({ OPENROUTER_API_KEY: "sk-or-secret", RERANKER: "bad" });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain("sk-or-secret");
      expect((e as Error).message).not.toContain("bad");
    }
  });

  it("E6: uses the local default model for local embeddings", () => {
    const env = loadEnv({ OPENROUTER_API_KEY: "k", EMBEDDINGS_PROVIDER: "local" });
    expect(env.EMBEDDINGS_MODEL).toBe("Xenova/bge-small-en-v1.5");
  });

  it("uses LLM_GRADER_MODEL when set and treats empty strings as unset", () => {
    expect(loadEnv({ OPENROUTER_API_KEY: "k", LLM_GRADER_MODEL: "x/y" }).LLM_GRADER_MODEL).toBe(
      "x/y",
    );
    expect(loadEnv({ OPENROUTER_API_KEY: "k", LLM_GRADER_MODEL: "" }).LLM_GRADER_MODEL).toBe(
      "nvidia/nemotron-3.5-super-vl:free",
    );
  });
});
