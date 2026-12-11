import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DocumentLoadError, loadDocs } from "../../src/ingest/loader.js";
import { SAMPLE_DOCS } from "../helpers.js";

const fixture = (n: string) => path.resolve("tests/fixtures/docs", n);

describe("loadDocs", () => {
  it("L1: loads the 12 sample docs with string versions", async () => {
    const docs = await loadDocs(SAMPLE_DOCS);
    expect(docs).toHaveLength(12);
    const v2 = docs.find((d) => d.sourcePath === "hr_leave_policy_v2.md");
    expect(v2?.version).toBe("2.0");
    expect(v2?.docId).toBe("hr-leave-policy");
    expect(docs.every((d) => d.searchable)).toBe(true);
  });

  it("L2: a doc with no team throws and names the file", async () => {
    await expect(loadDocs(fixture("no-team"))).rejects.toThrow(DocumentLoadError);
    await expect(loadDocs(fixture("no-team"))).rejects.toThrow(/no_team\.md/);
  });

  it("L3: an unknown team is rejected", async () => {
    await expect(loadDocs(fixture("bad-team"))).rejects.toThrow(DocumentLoadError);
  });

  it("L4: YAML dates become YYYY-MM-DD and 1.10 stays a string", async () => {
    const [doc] = await loadDocs(fixture("dated"));
    expect(doc?.date).toBe("2026-01-05");
    expect(doc?.version).toBe("1.10");
  });

  it("L5: a file with no front matter (like the answer key) is rejected", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ska-loader-"));
    writeFileSync(path.join(dir, "test_questions_all.md"), "# Questions\n\nQ1: ...\n");
    await expect(loadDocs(dir)).rejects.toThrow(/test_questions_all\.md/);
  });

  it("the sample docs directory does not contain the answer key", async () => {
    const docs = await loadDocs(SAMPLE_DOCS);
    expect(docs.some((d) => d.sourcePath.includes("test_questions"))).toBe(false);
  });
});
