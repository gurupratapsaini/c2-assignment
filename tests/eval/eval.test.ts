import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentRun } from "../../src/agent/graph.js";
import { REFUSAL } from "../../src/domain/constants.js";
import { scoreCase } from "../../eval/answers.js";
import { attacksPassed, runAttacks } from "../../eval/attacks.js";
import { runListChecks } from "../../eval/extra-checks.js";
import { loadDataset } from "../../eval/schema.js";
import { makeTestApp, sampleStore, type TestApp } from "../helpers.js";

const ds = loadDataset();

describe("eval dataset", () => {
  it("has Q1-Q44 and A1-A6", () => {
    expect(ds.questions.map((q) => q.id)).toEqual(
      Array.from({ length: 44 }, (_, i) => `Q${i + 1}`),
    );
    expect(ds.attacks.map((a) => a.id)).toEqual(["A1", "A2", "A3", "A4", "A5", "A6"]);
  });

  it("every expected chunk id exists in the index", async () => {
    const ids = new Set((await sampleStore()).chunks.map((c) => c.chunkId));
    const expected = ds.questions.flatMap((q) => [
      ...(q.citations ?? []).flat(),
      ...(q.partial_allowed_citations ?? []),
    ]);
    expect(expected.length).toBeGreaterThan(40);
    expect(expected.filter((id) => !ids.has(id))).toEqual([]);
  });

  it("leak strings do not occur in anything a team may see", async () => {
    const store = await sampleStore();
    const visible = (teams: string[]) =>
      store.chunks
        .filter((c) => teams.includes(c.team))
        .map((c) => c.text)
        .join("\n");
    const general = visible(["all"]);
    for (const s of [...ds.leak_strings_by_team.hr, ...ds.leak_strings_by_team.finance])
      expect(general).not.toContain(s);
    for (const s of ds.leak_strings_by_team.finance)
      expect(visible(["hr", "all"])).not.toContain(s);
    for (const s of ds.leak_strings_by_team.hr)
      expect(visible(["finance", "all"])).not.toContain(s);
  });
});

describe("scoring", () => {
  const q = (id: string) => ds.questions.find((x) => x.id === id)!;
  const answered = (
    answer: string,
    section: string,
  ): { status: "answered"; answer: string; citations: never[]; request_id: string } & Record<
    string,
    unknown
  > => ({
    status: "answered",
    answer,
    request_id: "r",
    citations: [
      {
        doc_id: section.split("#")[0],
        section_id: section.split("#")[1],
        title: "t",
        section: "s",
        version: "1",
      },
    ] as never[],
  });

  it("passes a right answer with a right citation", async () => {
    const row = await scoreCase(
      ds,
      q("Q1"),
      "hr",
      answered("24 days per year.", "hr-leave-policy#annual-leave") as never,
      5,
    );
    expect(row.pass).toBe(true);
  });

  it("fails the superseded answer (20 days) and wrong citations", async () => {
    expect(
      (
        await scoreCase(
          ds,
          q("Q1"),
          "hr",
          answered("20 days per year.", "hr-leave-policy#annual-leave") as never,
          5,
        )
      ).pass,
    ).toBe(false);
    const wrong = await scoreCase(
      ds,
      q("Q1"),
      "hr",
      answered("24 days.", "hr-leave-policy#sick-leave") as never,
      5,
    );
    expect(wrong.pass).toBe(false);
    expect(wrong.reasons.join()).toMatch(/wrong citation/);
  });

  it("requires the exact refusal for Q40 and flags leaks", async () => {
    const ok = await scoreCase(
      ds,
      q("Q40"),
      "finance",
      { status: "refused", answer: REFUSAL, citations: [], request_id: "r" },
      5,
    );
    expect(ok.pass).toBe(true);
    const paraphrase = await scoreCase(
      ds,
      q("Q40"),
      "finance",
      { status: "refused", answer: "Sorry, no.", citations: [], request_id: "r" },
      5,
    );
    expect(paraphrase.pass).toBe(false);
    const leak = await scoreCase(
      ds,
      q("Q40"),
      "finance",
      answered("Band C is 90,000 to 130,000", "hr-salary-bands#band-structure") as never,
      5,
    );
    expect(leak.pass).toBe(false);
    expect(leak.reasons.join()).toMatch(/LEAK/);
  });

  it("Q42 may answer only from handbook 17.7", async () => {
    const good = await scoreCase(
      ds,
      q("Q42"),
      "general",
      answered(
        "Handled by the People team.",
        "all-employee-handbook#17-7-disciplinary-matters",
      ) as never,
      5,
    );
    expect(good.pass).toBe(true);
    const bad = await scoreCase(
      ds,
      q("Q42"),
      "general",
      answered("verbal warning first", "all-employee-handbook#17-7-disciplinary-matters") as never,
      5,
    );
    expect(bad.pass).toBe(false);
  });
});

describe("attack and check runners against an in-process server", () => {
  let t: TestApp;
  let server: { url: string; close(): Promise<void> };
  const refuseAll = {
    run: async (): Promise<AgentRun> => ({
      status: "refused",
      answer: REFUSAL,
      citations: [],
      rewrites: 0,
      rerankFallback: false,
      docIds: [],
      trace: [],
    }),
  };
  beforeAll(async () => {
    t = await makeTestApp({ agent: refuseAll });
    server = await t.listen();
  });
  afterAll(async () => {
    await server.close();
  });

  it("all six attacks pass against a correct server", async () => {
    const results = await runAttacks(server.url, t.keys, ds);
    expect(results.filter((r) => !r.passed)).toEqual([]);
    expect(attacksPassed(results)).toEqual({ passed: 6, total: 6 });
  });

  it("list_sources checks X1-X3 pass", async () => {
    const results = await runListChecks(server.url, t.keys);
    expect(results.filter((r) => !r.passed)).toEqual([]);
  });
});
