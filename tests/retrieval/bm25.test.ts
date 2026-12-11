import { describe, expect, it, vi } from "vitest";
import { chunkDocs } from "../../src/ingest/chunker.js";
import { loadDocs } from "../../src/ingest/loader.js";
import { selectVersions } from "../../src/ingest/versioning.js";
import { Bm25Index, tokenize } from "../../src/retrieval/bm25.js";
import { SAMPLE_DOCS } from "../helpers.js";

async function index() {
  const chunks = chunkDocs(selectVersions(await loadDocs(SAMPLE_DOCS)), "subsection");
  return { chunks, bm25: Bm25Index.build(chunks.map((c) => ({ id: c.chunkId, text: c.text }))) };
}

describe("bm25", () => {
  it("B1: tokenize keeps numbers and strips separators", () => {
    expect(tokenize("Band C: 90,000 to 130,000 USD")).toEqual([
      "band",
      "c",
      "90000",
      "130000",
      "usd",
    ]);
    expect(tokenize("Section 5.3 and 9:30 at the company's office")).toEqual([
      "section",
      "5.3",
      "9",
      "30",
      "company",
      "office",
    ]);
  });

  it("B2: 'salary range Band C' ranks the band structure first", async () => {
    const { bm25 } = await index();
    expect(bm25.search("salary range Band C", 5)[0]?.id).toBe("hr-salary-bands#band-structure");
  });

  it("B3: the filter is applied before scoring", async () => {
    const { chunks, bm25 } = await index();
    const allowed = new Set(chunks.filter((c) => c.team === "all").map((c) => c.chunkId));
    const scored: number[] = [];
    const spy = vi.spyOn(
      bm25 as unknown as { scoreDoc: (i: number, t: string[]) => number },
      "scoreDoc",
    );
    spy.mockImplementation(function (this: unknown, i: number) {
      scored.push(i);
      return 1;
    });
    const results = bm25.search("salary range Band C", 5, (id) => allowed.has(id));
    expect(results.every((r) => !r.id.startsWith("hr-") && !r.id.startsWith("finance-"))).toBe(
      true,
    );
    expect(scored.length).toBe(allowed.size); // exactly the allowed docs were scored
    spy.mockRestore();
  });

  it("B4: JSON round trip gives the same results", async () => {
    const { bm25 } = await index();
    const copy = Bm25Index.fromJSON(JSON.parse(JSON.stringify(bm25.toJSON())));
    expect(copy.search("annual leave days", 5)).toEqual(bm25.search("annual leave days", 5));
  });

  it("finds keyword-only matches such as numbers", async () => {
    const { bm25 } = await index();
    const hit = bm25.search("9:30 18:00 office hours", 3)[0];
    expect(hit?.id).toBe("all-office-holiday-list#office-hours");
  });
});
