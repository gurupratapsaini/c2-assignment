import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeDocsHash } from "../../src/ingest/build-index.js";
import { IndexStore } from "../../src/retrieval/index-store.js";

const files = ["data/index.json", "data/index.chapter.json"];

// T5.4: a committed index must match the current sample docs (catches a stale index).
describe("committed index files", () => {
  for (const file of files) {
    it.skipIf(!existsSync(file))(`${file} matches sample_docs`, async () => {
      const store = await IndexStore.load(file);
      expect(store).not.toBeNull();
      expect(store!.manifest.docsHash).toBe(await computeDocsHash("sample_docs"));
      expect(JSON.stringify(store!.manifest)).not.toContain("test_questions_all");
    });
  }
});
