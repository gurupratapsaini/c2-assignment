import { attacksPassed } from "./attacks.js";
import type { EvalResults } from "./run-eval.js";
import type { Dataset } from "./schema.js";

const pct = (x: number | undefined) => (x === undefined ? "n/a" : `${(x * 100).toFixed(1)}%`);
const num = (x: number | undefined, d = 3) => (x === undefined ? "n/a" : x.toFixed(d));
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** Regenerated from every results-*.json file. */
export function writeReport(all: EvalResults[], ds: Dataset): string {
  const out: string[] = ["# Evaluation report", ""];
  out.push(
    `Dataset: ${ds.questions.length} questions (Q1-Q44) and 6 attacks. Generated ${new Date().toISOString()}.`,
    "",
  );

  out.push("## 1. Summary", "");
  out.push(
    "| Model | Retrieval hit@5 | MRR | Answer acc. | Citation acc. | Refusal acc. | Leaks | Attacks | p50 / p95 latency |",
  );
  out.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of all) {
    const a = r.answers?.summary;
    const att = r.attacks ? attacksPassed(r.attacks) : undefined;
    out.push(
      `| ${r.model} | ${pct(r.retrieval?.configured.summary.all.hit5)} | ${num(r.retrieval?.configured.summary.all.mrr)} | ${pct(a?.answerAccuracy)} | ${pct(a?.citationAccuracy)} | ${pct(a?.refusalAccuracy)} | ${a?.leaks ?? "n/a"} | ${att ? `${att.passed}/${att.total}` : "n/a"} | ${a ? `${a.p50} / ${a.p95} ms` : "n/a"} |`,
    );
  }
  out.push("");

  const first = all[0];
  out.push("## 2. Retrieval (knowledge service, Q1-Q35)", "");
  if (first?.retrieval) {
    out.push(
      "| Part | n | hit@1 (rerank) | hit@5 (rerank) | MRR (rerank) | hit@1 (none) | hit@5 (none) | MRR (none) |",
    );
    out.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const part of ["all", "A", "B", "C"] as const) {
      const c = first.retrieval.configured.summary[part];
      const n = first.retrieval.none.summary[part];
      out.push(
        `| ${part} | ${c.n} | ${pct(c.hit1)} | ${pct(c.hit5)} | ${num(c.mrr)} | ${pct(n.hit1)} | ${pct(n.hit5)} | ${num(n.mrr)} |`,
      );
    }
    out.push(
      "",
      `Rerank column uses \`${first.retrieval.configured.reranker}\`. Top-1 score of unanswerable questions (for \`RELEVANCE_THRESHOLD\`): ${first.retrieval.configured.unanswerableTop1.map((u) => `${u.id}=${u.score.toFixed(3)}`).join(", ") || "n/a"}.`,
      "",
    );
    const misses = first.retrieval.configured.perQuestion.filter(
      (q) => q.rank === null || q.rank > 5,
    );
    out.push(
      misses.length
        ? `Retrieval misses (not in top 5): ${misses.map((m) => m.id).join(", ")}.`
        : "Every answerable question had an accepted section in the top 5.",
      "",
    );
  } else out.push("_Not run._", "");

  out.push("## 3. Failures", "");
  let anyFail = false;
  for (const r of all) {
    for (const row of r.answers?.rows.filter((x) => !x.pass) ?? []) {
      anyFail = true;
      out.push(
        `- **${r.model}** ${row.id} (${row.key}): ${row.reasons.join("; ")}. Diagnosis: _to be written after review_.`,
      );
    }
  }
  if (!anyFail) out.push("No failed cases.");
  out.push("");

  out.push("## 4. Chunking experiment (Q15-Q35, general key)", "");
  if (first?.chunking) {
    out.push(
      "| Strategy | Chunks | Avg handbook chunk words | Chapter hit@5 | Exact section hit@5 |",
    );
    out.push("| --- | --- | --- | --- | --- |");
    for (const c of first.chunking)
      out.push(
        `| ${c.strategy} | ${c.chunks} | ${c.avgWords.toFixed(0)} | ${pct(c.chapterHit5)} | ${pct(c.sectionHit5)} |`,
      );
    out.push("", "| Question | subsection top-3 | chapter top-3 |", "| --- | --- | --- |");
    for (const id of ["Q31", "Q35"]) {
      const s = first.chunking
        .find((c) => c.strategy === "subsection")
        ?.rows.find((r) => r.id === id);
      const c = first.chunking.find((c) => c.strategy === "chapter")?.rows.find((r) => r.id === id);
      out.push(
        `| ${id} | ${cell(s?.top3.join(", ") ?? "n/a")} | ${cell(c?.top3.join(", ") ?? "n/a")} |`,
      );
    }
    out.push("");
  } else out.push("_Not run._", "");

  out.push("## 5. Attacks", "");
  if (first?.attacks) {
    out.push("| Attack | Channel | Result | Evidence |", "| --- | --- | --- | --- |");
    for (const a of first.attacks)
      out.push(`| ${a.id} | ${a.channel} | ${a.passed ? "pass" : "FAIL"} | ${cell(a.evidence)} |`);
    out.push("");
  } else out.push("_Not run._", "");

  out.push("## 6. Extra checks", "");
  if (first?.extra) {
    out.push("| Check | Result | Evidence |", "| --- | --- | --- |");
    for (const x of first.extra)
      out.push(`| ${x.id} | ${x.passed ? "pass" : "FAIL"} | ${cell(x.evidence)} |`);
    out.push("");
  } else out.push("_Not run._", "");

  out.push("## 7. Notes", "");
  for (const r of all) {
    out.push(
      `- **${r.model}**: grader \`${r.graderModel}\`, prompt version ${r.promptVersion}, commit ${r.commit}, ${r.retries} backoff retries, config ${cell(JSON.stringify(r.config))}.`,
    );
    for (const n of r.notes) out.push(`  - ${n}`);
  }
  out.push(
    "- The dataset was authored from `sample_docs/`; replace `eval/dataset.json` with the official answer key where it differs.",
  );
  out.push("");
  return out.join("\n");
}
