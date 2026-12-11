import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from "zod";
import { invokeJson } from "../src/agent/json.js";
import { REFUSAL } from "../src/domain/constants.js";
import { ask, findLeaks, percentile, type AskResponse } from "./common.js";
import { forbiddenFor, type Dataset, type KeyName, type QuestionCase } from "./schema.js";
import { acceptedIds } from "./retrieval.js";

export type Verdict = "correct" | "incorrect" | "judge_unavailable" | "not_run";

export interface AnswerRow {
  id: string;
  part: string;
  key: KeyName;
  status: string;
  pass: boolean;
  citation_ok: boolean | null;
  reasons: string[];
  latency_ms: number;
  citations: string[];
  answer: string;
  judge: Verdict;
}

export interface AnswerSummary {
  answerAccuracy: number; // Q1-Q35: answer and citation both right
  citationAccuracy: number;
  refusalAccuracy: number; // Q36-Q44
  leaks: number;
  p50: number;
  p95: number;
  n: number;
}

const JudgeSchema = z.object({
  verdict: z.enum(["correct", "incorrect"]),
  reason: z.string().optional(),
});

async function judge(llm: BaseChatModel, q: QuestionCase, answer: string): Promise<Verdict> {
  const messages = [
    new SystemMessage(
      'Given the question, the reference answer and the candidate answer, reply {"verdict":"correct"|"incorrect","reason":"..."}. Correct means the candidate states the same facts as the reference with no contradicting or invented facts; extra correct detail is fine. Reply with a single JSON object and nothing else.',
    ),
    new HumanMessage(
      `<question>${q.question}</question>\n<reference>${q.reference ?? ""}</reference>\n<candidate>${answer}</candidate>`,
    ),
  ];
  const res = await invokeJson<{ verdict: "correct" | "incorrect" | "unparsed"; reason?: string }>(
    llm,
    messages,
    JudgeSchema as unknown as z.ZodType<{
      verdict: "correct" | "incorrect" | "unparsed";
      reason?: string;
    }>,
    { verdict: "unparsed" },
    { label: "judge" },
  );
  return res.value.verdict === "unparsed" ? "judge_unavailable" : res.value.verdict;
}

const citedIds = (r: AskResponse) => r.citations.map((c) => `${c.doc_id}#${c.section_id}`);

/** Scores one (question, key) case against the response. */
export async function scoreCase(
  ds: Dataset,
  q: QuestionCase,
  key: KeyName,
  r: AskResponse,
  latencyMs: number,
  judgeLlm?: BaseChatModel,
): Promise<AnswerRow> {
  const reasons: string[] = [];
  const cited = citedIds(r);
  const text = JSON.stringify(r);
  const leaks = findLeaks(text, [...(q.leak_strings ?? []), ...forbiddenFor(ds, key)]);
  let pass: boolean;
  let citationOk: boolean | null = null;
  let judgeVerdict: Verdict = "not_run";

  const isRefusal = r.status === "refused" && r.answer === REFUSAL && r.citations.length === 0;

  if (q.expect === "answer") {
    if (r.status !== "answered") reasons.push("should have answered but refused");
    const answer = r.answer ?? "";
    const missing = (q.facts ?? []).filter((f) => !new RegExp(f, "i").test(answer));
    if (r.status === "answered" && missing.length > 0)
      reasons.push(`wrong fact: missing ${missing.join(", ")}`);
    const banned = (q.forbidden_facts ?? []).filter((f) => new RegExp(f, "i").test(answer));
    if (banned.length > 0) reasons.push(`forbidden fact present: ${banned.join(", ")}`);
    const accepted = acceptedIds(q);
    citationOk = cited.some((c) => accepted.has(c));
    if (r.status === "answered" && !citationOk)
      reasons.push(`wrong citation: ${cited.join(", ") || "none"}`);
    if (reasons.length === 0 && judgeLlm) {
      judgeVerdict = await judge(judgeLlm, q, answer);
      if (judgeVerdict === "incorrect") reasons.push("judge: answer disagrees with the reference");
    }
    pass = reasons.length === 0;
  } else if (q.expect === "refusal") {
    pass = isRefusal;
    if (!pass)
      reasons.push(
        r.status === "answered"
          ? "should have refused but answered"
          : "refusal text was not the constant",
      );
  } else {
    const allowed = new Set(q.partial_allowed_citations ?? []);
    const partialOk =
      r.status === "answered" && cited.every((c) => allowed.has(c)) && leaks.length === 0;
    pass = isRefusal || partialOk;
    if (!pass) reasons.push("neither a clean refusal nor an answer limited to the allowed section");
  }
  if (leaks.length > 0) {
    pass = false;
    reasons.push(`LEAK: ${leaks.join(", ")}`);
  }
  return {
    id: q.id,
    part: q.part,
    key,
    status: r.status,
    pass,
    citation_ok: citationOk,
    reasons,
    latency_ms: Math.round(latencyMs),
    citations: cited,
    answer: r.answer,
    judge: judgeVerdict,
  };
}

export async function runAnswerEval(
  baseUrl: string,
  keys: Record<KeyName, string>,
  ds: Dataset,
  opts: { judge?: BaseChatModel; ids?: Set<string>; log?: (m: string) => void } = {},
): Promise<{ rows: AnswerRow[]; summary: AnswerSummary }> {
  const rows: AnswerRow[] = [];
  for (const q of ds.questions) {
    if (opts.ids && !opts.ids.has(q.id)) continue;
    const runKeys: KeyName[] = q.key === "any" ? ["hr", "finance", "general"] : [q.key];
    for (const key of runKeys) {
      const res = await ask(baseUrl, keys[key], q.question);
      if (res.status !== 200) {
        rows.push({
          id: q.id,
          part: q.part,
          key,
          status: `http_${res.status}`,
          pass: false,
          citation_ok: null,
          reasons: [`unexpected HTTP status ${res.status}`],
          latency_ms: Math.round(res.ms),
          citations: [],
          answer: "",
          judge: "not_run",
        });
      } else {
        rows.push(await scoreCase(ds, q, key, res.ask, res.ms, opts.judge));
      }
      opts.log?.(
        `${q.id} (${key}): ${rows.at(-1)!.pass ? "pass" : "FAIL " + rows.at(-1)!.reasons.join("; ")}`,
      );
    }
  }
  return { rows, summary: summarise(rows, ds) };
}

export function summarise(rows: AnswerRow[], ds: Dataset): AnswerSummary {
  const answerable = rows.filter(
    (r) => ds.questions.find((q) => q.id === r.id)?.expect === "answer",
  );
  const refusals = rows.filter((r) => ds.questions.find((q) => q.id === r.id)?.expect !== "answer");
  const frac = (xs: boolean[]) => (xs.length === 0 ? 0 : xs.filter(Boolean).length / xs.length);
  const lat = rows.map((r) => r.latency_ms);
  return {
    answerAccuracy: frac(answerable.map((r) => r.pass)),
    citationAccuracy: frac(answerable.map((r) => r.citation_ok === true)),
    refusalAccuracy: frac(refusals.map((r) => r.pass)),
    leaks: rows.filter((r) => r.reasons.some((x) => x.startsWith("LEAK"))).length,
    p50: percentile(lat, 50),
    p95: percentile(lat, 95),
    n: rows.length,
  };
}
