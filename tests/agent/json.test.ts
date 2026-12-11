import { describe, expect, it } from "vitest";
import { z } from "zod";
import { extractJson, invokeJson } from "../../src/agent/json.js";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

class Scripted {
  calls = 0;
  constructor(private readonly replies: string[]) {}
  async invoke() {
    return { content: this.replies[Math.min(this.calls++, this.replies.length - 1)] ?? "" };
  }
  get model() {
    return this as unknown as BaseChatModel;
  }
}

const RouteSchema = z.object({ route: z.enum(["knowledge", "other"]) });
const fallback = { route: "knowledge" as const };

describe("tolerant JSON", () => {
  it("J1: plain JSON, 1 attempt", async () => {
    const llm = new Scripted(['{"route":"knowledge"}']);
    const r = await invokeJson(llm.model, [], RouteSchema, { route: "other" });
    expect(r).toEqual({ value: { route: "knowledge" }, usedFallback: false, attempts: 1 });
  });

  it("J2: a fenced block", async () => {
    const r = await invokeJson(
      new Scripted(['```json\n{"route":"other"}\n```']).model,
      [],
      RouteSchema,
      fallback,
    );
    expect(r.value.route).toBe("other");
  });

  it("J3: a think block, even with braces inside it", async () => {
    const r = await invokeJson(
      new Scripted(['<think>hmm {not json}</think>\n{"route":"other"}']).model,
      [],
      RouteSchema,
      fallback,
    );
    expect(r.value.route).toBe("other");
  });

  it("J4: trailing prose and trailing commas", () => {
    expect(extractJson('Sure! Here it is: {"a":1,} Hope that helps')).toEqual({ a: 1 });
  });

  it("J5: invalid output, then a valid retry", async () => {
    const llm = new Scripted(["nope", '{"route":"other"}']);
    const r = await invokeJson(llm.model, [], RouteSchema, fallback);
    expect(r).toMatchObject({ usedFallback: false, attempts: 2, value: { route: "other" } });
    expect(llm.calls).toBe(2);
  });

  it("J6: two failures give the fallback", async () => {
    const r = await invokeJson(new Scripted(["nope", "still nope"]).model, [], RouteSchema, {
      route: "other",
    });
    expect(r).toMatchObject({ usedFallback: true, value: { route: "other" } });
  });

  it("J7: valid JSON of the wrong shape twice gives the fallback", async () => {
    const r = await invokeJson(
      new Scripted(['{"route":"maybe"}']).model,
      [],
      RouteSchema,
      fallback,
    );
    expect(r.usedFallback).toBe(true);
  });

  it("J8: braces inside strings are handled", () => {
    expect(
      extractJson('{"answer":"use {braces} carefully","can_answer":true,"citations":[]}'),
    ).toEqual({
      answer: "use {braces} carefully",
      can_answer: true,
      citations: [],
    });
  });

  it("handles an unclosed think tag and array content parts", async () => {
    expect(extractJson('<think>still thinking {"route":"x"}')).toBeUndefined();
    const llm = {
      invoke: async () => ({ content: [{ type: "text", text: '{"route":"other"}' }] }),
    } as unknown as BaseChatModel;
    expect((await invokeJson(llm, [], RouteSchema, fallback)).value.route).toBe("other");
  });

  it("passes LLM errors through instead of swallowing them", async () => {
    const llm = {
      invoke: async () => {
        throw new Error("boom");
      },
    } as unknown as BaseChatModel;
    await expect(invokeJson(llm, [], RouteSchema, fallback)).rejects.toThrow("boom");
  });
});
