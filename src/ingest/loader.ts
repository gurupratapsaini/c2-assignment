import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import { z } from "zod";
import type { SourceDoc } from "../domain/types.js";

export class DocumentLoadError extends Error {
  constructor(
    public file: string,
    public reason: string,
  ) {
    super(`Cannot load document ${file}: ${reason}`);
    this.name = "DocumentLoadError";
  }
}

const FrontMatterSchema = z.object({
  title: z.string().trim().min(1),
  doc_id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  team: z.enum(["hr", "finance", "all"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  version: z.string().regex(/^\d+(\.\d+){0,2}$/),
  status: z.string().trim().min(1).default("current"),
});

/** Read a scalar from the raw front matter text, so "2.0" is not turned into the number 2. */
function rawScalar(frontMatter: string, key: string): string | undefined {
  const m = new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`, "m").exec(frontMatter);
  if (!m || m[1] === undefined) return undefined;
  return m[1].replace(/^(["'])(.*)\1$/, "$2");
}

function normaliseDate(value: unknown, raw: string | undefined): string | undefined {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "string") return value;
  return raw;
}

export async function loadDocs(docsDir: string): Promise<SourceDoc[]> {
  const entries = await readdir(docsDir, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => e.name)
    .sort();

  const docs: SourceDoc[] = [];
  for (const file of files) {
    const text = await readFile(path.join(docsDir, file), "utf8");
    docs.push(parseDoc(file, text));
  }
  return docs;
}

export function parseDoc(file: string, text: string): SourceDoc {
  let parsed: matter.GrayMatterFile<string>;
  try {
    parsed = matter(text.replace(/\r\n?/g, "\n"), {}); // options given: skips gray-matter's content cache
  } catch {
    throw new DocumentLoadError(file, "front matter is not valid YAML");
  }
  const data = parsed.data as Record<string, unknown>;
  if (Object.keys(data).length === 0) throw new DocumentLoadError(file, "missing front matter");

  const fm = parsed.matter;
  const candidate = {
    title: data.title,
    doc_id: data.doc_id,
    team: data.team,
    date: normaliseDate(data.date, rawScalar(fm, "date")),
    version: rawScalar(fm, "version"),
    status: data.status,
  };
  const result = FrontMatterSchema.safeParse(candidate);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new DocumentLoadError(file, `invalid front matter field(s): ${fields}`);
  }
  const fmData = result.data;
  return {
    docId: fmData.doc_id,
    title: fmData.title,
    team: fmData.team,
    date: fmData.date,
    version: fmData.version,
    status: fmData.status,
    sourcePath: file,
    body: parsed.content.replace(/\r\n?/g, "\n"),
    searchable: true,
  };
}
