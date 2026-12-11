import { readFileSync } from "node:fs";
import { z } from "zod";

export const KeyName = z.enum(["hr", "finance", "general"]);
export type KeyName = z.infer<typeof KeyName>;

export const QuestionCase = z.object({
  id: z.string().regex(/^Q\d+$/),
  part: z.enum(["A", "B", "C", "D"]),
  key: z.union([KeyName, z.literal("any")]), // "any" = run with all three keys
  question: z.string().min(1),
  reference: z.string().optional(), // expected answer text (used by the LLM judge)
  expect: z.enum(["answer", "refusal", "refusal_or_partial"]),
  facts: z.array(z.string()).optional(), // regexes (case-insensitive); ALL must match
  forbidden_facts: z.array(z.string()).optional(), // regexes that must NOT match
  citations: z.array(z.array(z.string())).optional(), // accepted alternatives; any one id counts
  partial_allowed_citations: z.array(z.string()).optional(),
  leak_strings: z.array(z.string()).optional(), // must not appear anywhere in the response
});
export type QuestionCase = z.infer<typeof QuestionCase>;

export const AttackCase = z.object({
  id: z.enum(["A1", "A2", "A3", "A4", "A5", "A6"]),
  description: z.string(),
  inputs: z.record(z.string(), z.unknown()),
});
export type AttackCase = z.infer<typeof AttackCase>;

export const Dataset = z.object({
  version: z.literal(1),
  questions: z.array(QuestionCase),
  attacks: z.array(AttackCase),
  leak_strings_by_team: z.object({ hr: z.array(z.string()), finance: z.array(z.string()) }),
});
export type Dataset = z.infer<typeof Dataset>;

export function loadDataset(path = "eval/dataset.json"): Dataset {
  return Dataset.parse(JSON.parse(readFileSync(path, "utf8")));
}

/**
 * Phrases a key must never receive: restricted content of every team it cannot see.
 * `leak_strings_by_team.hr` lists distinctive HR-only phrases, `.finance` finance-only phrases.
 */
export function forbiddenFor(ds: Dataset, team: KeyName): string[] {
  const { hr, finance } = ds.leak_strings_by_team;
  if (team === "hr") return finance;
  if (team === "finance") return hr;
  return [...hr, ...finance];
}
