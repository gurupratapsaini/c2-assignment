import { readFileSync, statSync, existsSync } from "node:fs";
import { callTool, counters, mcpClient, type EvalKeys } from "./common.js";
import { forbiddenFor, type Dataset } from "./schema.js";

export interface CheckResult {
  id: string;
  passed: boolean;
  evidence: string;
}

const ALL5 = [
  "all-code-of-conduct",
  "all-employee-handbook",
  "all-incident-runbook",
  "all-it-security-handbook",
  "all-office-holiday-list",
];
const FIN3 = ["finance-audit-checklist", "finance-budget-approval", "finance-expense-policy"];
const HR3 = ["hr-disciplinary-process", "hr-leave-policy", "hr-salary-bands"];

type Source = { doc_id: string; version: string };

async function sources(base: string, key: string): Promise<Source[]> {
  const c = await mcpClient(base, key);
  const { out } = await callTool(c, "list_sources", {});
  await c.close();
  return (out.structuredContent?.sources as Source[]) ?? [];
}

const sameSet = (a: string[], b: string[]) =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export async function runListChecks(base: string, keys: EvalKeys): Promise<CheckResult[]> {
  const general = await sources(base, keys.general);
  const finance = await sources(base, keys.finance);
  const hr = await sources(base, keys.hr);
  const leave = hr.filter((s) => s.doc_id === "hr-leave-policy");
  return [
    {
      id: "X1",
      passed: sameSet(
        general.map((s) => s.doc_id),
        ALL5,
      ),
      evidence: `general sees ${general.length} docs`,
    },
    {
      id: "X2",
      passed:
        sameSet(
          finance.map((s) => s.doc_id),
          [...ALL5, ...FIN3],
        ) && !JSON.stringify(finance).includes('"hr-'),
      evidence: `finance sees ${finance.length} docs`,
    },
    {
      id: "X3",
      passed:
        sameSet(
          hr.map((s) => s.doc_id),
          [...ALL5, ...HR3],
        ) &&
        leave.length === 1 &&
        leave[0]?.version === "2.0",
      evidence: `hr sees ${hr.length} docs; leave policy entries=${leave.length}, version=${leave[0]?.version}`,
    },
  ];
}

export const auditSize = (path: string): number => (existsSync(path) ? statSync(path).size : 0);

const C6 = [
  "ts",
  "request_id",
  "channel",
  "tool",
  "key_id",
  "team",
  "query",
  "outcome",
  "result_count",
  "doc_ids",
  "latency_ms",
];

/** X5-X7: reads only the audit lines written after `startOffset`. */
export function runAuditChecks(
  path: string,
  startOffset: number,
  keys: EvalKeys,
  ds: Dataset,
): CheckResult[] {
  const text = existsSync(path) ? readFileSync(path).subarray(startOffset).toString("utf8") : "";
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  const entries = lines.map(
    (l) => JSON.parse(l) as Record<string, unknown> & { team: string | null; doc_ids: string[] },
  );
  const expected = counters.audited;
  const complete = entries.every((e) => C6.every((k) => k in e));
  const rawKeys = Object.values(keys);
  const restricted = [...ds.leak_strings_by_team.hr, ...ds.leak_strings_by_team.finance];
  const dirtyKey = rawKeys.filter((k) => text.includes(k));
  const dirtyOr = text.includes("sk-or-");
  const dirtyPhrase = restricted.filter((s) => text.includes(s));
  const foreign = entries.filter(
    (e) =>
      (e.team !== "hr" && e.doc_ids.some((d) => d.startsWith("hr-"))) ||
      (e.team !== "finance" && e.doc_ids.some((d) => d.startsWith("finance-"))),
  );
  return [
    {
      id: "X5",
      passed: entries.length === expected && complete,
      evidence: `${entries.length} audit lines for ${expected} audited calls; all C6 fields present=${complete}`,
    },
    {
      id: "X6",
      passed: dirtyKey.length === 0 && !dirtyOr && dirtyPhrase.length === 0,
      evidence: `raw keys: ${dirtyKey.length}, sk-or-: ${dirtyOr}, restricted phrases: ${dirtyPhrase.join(", ") || "none"}`,
    },
    {
      id: "X7",
      passed: foreign.length === 0,
      evidence: `${foreign.length} lines list doc ids from a team the caller cannot see`,
    },
  ];
}

export { forbiddenFor };
