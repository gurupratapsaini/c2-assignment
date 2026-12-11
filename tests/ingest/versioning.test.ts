import { describe, expect, it } from "vitest";
import { loadDocs } from "../../src/ingest/loader.js";
import { compareVersions, isSuperseded, selectVersions } from "../../src/ingest/versioning.js";
import type { SourceDoc } from "../../src/domain/types.js";
import { SAMPLE_DOCS } from "../helpers.js";

const doc = (over: Partial<SourceDoc>): SourceDoc => ({
  docId: "d",
  title: "D",
  team: "all",
  date: "2026-01-01",
  version: "1.0",
  status: "current",
  sourcePath: "d.md",
  body: "",
  searchable: true,
  ...over,
});

describe("versioning", () => {
  it("V1: sample docs keep only the latest leave policy", async () => {
    const docs = selectVersions(await loadDocs(SAMPLE_DOCS));
    const leave = docs.filter((d) => d.docId === "hr-leave-policy");
    expect(leave.find((d) => d.version === "2.0")?.searchable).toBe(true);
    expect(leave.find((d) => d.version === "1.0")?.searchable).toBe(false);
    expect(docs.filter((d) => d.docId !== "hr-leave-policy").every((d) => d.searchable)).toBe(true);
    expect(docs.filter((d) => d.searchable)).toHaveLength(11);
  });

  it("V2: 1.10 beats 1.9", () => {
    const docs = selectVersions([
      doc({ version: "1.9", sourcePath: "a.md" }),
      doc({ version: "1.10", sourcePath: "b.md" }),
    ]);
    expect(docs.find((d) => d.version === "1.10")?.searchable).toBe(true);
    expect(docs.find((d) => d.version === "1.9")?.searchable).toBe(false);
  });

  it("V3: a superseded highest version loses to the next current one", () => {
    const docs = selectVersions([
      doc({ version: "1.0", sourcePath: "a.md" }),
      doc({ version: "3.0", status: "superseded by version 4.0", sourcePath: "b.md" }),
    ]);
    expect(docs.find((d) => d.version === "1.0")?.searchable).toBe(true);
    expect(docs.find((d) => d.version === "3.0")?.searchable).toBe(false);
  });

  it("V4: compareVersions treats 2 and 2.0 as equal", () => {
    expect(compareVersions("2", "2.0")).toBe(0);
    expect(compareVersions("2.0", "1.10")).toBe(1);
    expect(compareVersions("1.10", "1.9")).toBe(1);
  });

  it("falls back to all versions if every one is superseded", () => {
    const docs = selectVersions([
      doc({ version: "1.0", status: "superseded", sourcePath: "a.md" }),
      doc({ version: "2.0", status: "superseded by 3", sourcePath: "b.md" }),
    ]);
    expect(docs.filter((d) => d.searchable).map((d) => d.version)).toEqual(["2.0"]);
  });

  it("isSuperseded", () => {
    expect(isSuperseded("superseded by version 2.0")).toBe(true);
    expect(isSuperseded("Superseded")).toBe(true);
    expect(isSuperseded("current")).toBe(false);
  });
});
