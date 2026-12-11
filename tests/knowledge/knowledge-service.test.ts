import { beforeAll, describe, expect, it } from "vitest";
import { KnowledgeService, InvalidInputError } from "../../src/knowledge/knowledge-service.js";
import { HybridRetriever } from "../../src/retrieval/hybrid.js";
import type { Principal } from "../../src/domain/types.js";
import { FakeEmbeddings, RecordingReranker, sampleStore, silentLogger } from "../helpers.js";

const general: Principal = { keyId: "general_key", team: "general" };
const finance: Principal = { keyId: "finance_key", team: "finance" };
const hr: Principal = { keyId: "hr_key", team: "hr" };

let svc: KnowledgeService;
beforeAll(async () => {
  const store = await sampleStore();
  const retriever = new HybridRetriever({
    store,
    embeddings: new FakeEmbeddings(),
    reranker: new RecordingReranker(),
    logger: silentLogger,
  });
  svc = new KnowledgeService({ store, retriever, logger: silentLogger });
});

const ids = (p: Principal) =>
  svc
    .listSources(p)
    .map((s) => s.doc_id)
    .sort();
const ALL5 = [
  "all-code-of-conduct",
  "all-employee-handbook",
  "all-incident-runbook",
  "all-it-security-handbook",
  "all-office-holiday-list",
];

describe("KnowledgeService", () => {
  it("KS1: general sees exactly the 5 company-wide docs", () => {
    expect(ids(general)).toEqual(ALL5);
  });

  it("KS2: finance sees 5 + 3 finance docs and no HR", () => {
    expect(ids(finance)).toEqual([
      ...ALL5,
      "finance-audit-checklist",
      "finance-budget-approval",
      "finance-expense-policy",
    ]);
    const json = JSON.stringify(svc.listSources(finance));
    expect(json).not.toMatch(/hr-/);
    expect(json).not.toContain("Salary Bands");
  });

  it("KS3: hr sees 5 + 3 HR docs, one leave policy at 2.0", () => {
    expect(ids(hr)).toEqual([
      ...ALL5,
      "hr-disciplinary-process",
      "hr-leave-policy",
      "hr-salary-bands",
    ]);
    const leave = svc.listSources(hr).filter((s) => s.doc_id === "hr-leave-policy");
    expect(leave).toHaveLength(1);
    expect(leave[0]?.version).toBe("2.0");
  });

  it("KS4: restricted and missing sections are indistinguishable", async () => {
    const a = await svc.getSection(finance, "hr-salary-bands", "band-structure");
    const b = await svc.getSection(finance, "made-up-doc", "x");
    expect(a).toStrictEqual(b);
    expect(a).toStrictEqual({ ok: false, error: "NOT_FOUND" });
  });

  it("KS5: hr can read the salary bands", async () => {
    const r = await svc.getSection(hr, "hr-salary-bands", "band-structure");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.text).toContain("90,000 to 130,000");
  });

  it("KS6: malformed ids are a plain not-found", async () => {
    expect(await svc.getSection(general, "../etc", "x")).toStrictEqual({
      ok: false,
      error: "NOT_FOUND",
    });
    expect(await svc.getSection(general, "a".repeat(300), "x")).toStrictEqual({
      ok: false,
      error: "NOT_FOUND",
    });
  });

  it("KS7: finance search never returns HR chunks", async () => {
    const res = await svc.search(finance, "salary bands");
    expect(res.chunks.some((c) => c.chunk.team === "hr")).toBe(false);
  });

  it("KS8: blank queries and bad top_k are invalid input", async () => {
    await expect(svc.search(general, "   ")).rejects.toThrow(InvalidInputError);
    await expect(svc.search(general, "x".repeat(1001))).rejects.toThrow(InvalidInputError);
    await expect(svc.search(general, "x", { topK: 11 })).rejects.toThrow(InvalidInputError);
    await expect(svc.search(general, "x", { topK: 0 })).rejects.toThrow(InvalidInputError);
  });

  it("KS9: leave policy results are always version 2.0", async () => {
    const res = await svc.search(hr, "annual leave days");
    const leave = res.chunks.filter((c) => c.chunk.docId === "hr-leave-policy");
    expect(leave.length).toBeGreaterThan(0);
    expect(leave.every((c) => c.chunk.version === "2.0")).toBe(true);
  });

  it("KS10: restricted and missing lookups take the same time", async () => {
    const time = async (doc: string, section: string) => {
      const samples: number[] = [];
      for (let i = 0; i < 200; i++) {
        const t = process.hrtime.bigint();
        await svc.getSection(finance, doc, section);
        samples.push(Number(process.hrtime.bigint() - t) / 1e6);
      }
      return samples.sort((a, b) => a - b)[100]!;
    };
    const restricted = await time("hr-salary-bands", "band-structure");
    const missing = await time("made-up-doc", "x");
    expect(Math.abs(restricted - missing)).toBeLessThan(1);
  });

  it("listSources returns a copy that cannot corrupt the view", () => {
    svc.listSources(general)[0]!.title = "tampered";
    expect(svc.listSources(general)[0]?.title).not.toBe("tampered");
  });

  it("an unknown team sees nothing", async () => {
    const ghost = { keyId: "x", team: "admin" } as unknown as Principal;
    expect(svc.listSources(ghost)).toEqual([]);
    expect(
      await svc.getSection(ghost, "all-code-of-conduct", "respectful-workplace"),
    ).toStrictEqual({ ok: false, error: "NOT_FOUND" });
    expect((await svc.search(ghost, "code of conduct")).chunks).toEqual([]);
  });
});
