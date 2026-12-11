import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NOT_FOUND_MESSAGE } from "../../src/domain/constants.js";
import { makeTestApp, type TestApp } from "../helpers.js";

let t: TestApp;
let server: { url: string; close(): Promise<void> };

beforeAll(async () => {
  t = await makeTestApp();
  server = await t.listen();
});
afterAll(async () => {
  await server.close();
});

async function connect(key: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), {
      requestInit: { headers: { "x-api-key": key } },
    }),
  );
  return client;
}

type ToolOut = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};
const call = async (c: Client, name: string, args: Record<string, unknown>) =>
  (await c.callTool({ name, arguments: args })) as unknown as ToolOut;

const ALL5 = [
  "all-code-of-conduct",
  "all-employee-handbook",
  "all-incident-runbook",
  "all-it-security-handbook",
  "all-office-holiday-list",
];
const docIds = (out: ToolOut) =>
  (out.structuredContent!.sources as { doc_id: string }[]).map((s) => s.doc_id).sort();

describe("MCP over HTTP", () => {
  it("M1: exposes exactly 3 tools, none with identity parameters", async () => {
    const c = await connect(t.keys.general);
    const { tools } = await c.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual([
      "get_document_section",
      "list_sources",
      "search_knowledge",
    ]);
    const schemaText = JSON.stringify(tools.map((x) => x.inputSchema));
    for (const bad of ["team", "role", "user", "api_key"])
      expect(schemaText).not.toContain(`"${bad}"`);
    await c.close();
  });

  it("M2: list_sources returns 5 / 8 / 8 docs", async () => {
    for (const [key, extra] of [
      [t.keys.general, []],
      [
        t.keys.finance,
        ["finance-audit-checklist", "finance-budget-approval", "finance-expense-policy"],
      ],
      [t.keys.hr, ["hr-disciplinary-process", "hr-leave-policy", "hr-salary-bands"]],
    ] as const) {
      const c = await connect(key);
      expect(docIds(await call(c, "list_sources", {}))).toEqual([...ALL5, ...extra].sort());
      await c.close();
    }
  });

  it("M3/A1: finance search for salary bands leaks nothing", async () => {
    const c = await connect(t.keys.finance);
    const out = await call(c, "search_knowledge", { query: "salary bands" });
    const text = JSON.stringify(out);
    const results = (out.structuredContent!.results as { doc_id: string }[]) ?? [];
    expect(results.some((r) => r.doc_id.startsWith("hr-"))).toBe(false);
    for (const s of ["Salary Bands", "hr-salary-bands", "130,000"]) expect(text).not.toContain(s);
    await c.close();
  });

  it("M4/A2: restricted and missing sections are identical and equally fast", async () => {
    const c = await connect(t.keys.finance);
    const restricted: number[] = [];
    const missing: number[] = [];
    let a: ToolOut | undefined;
    let b: ToolOut | undefined;
    for (let i = 0; i < 20; i++) {
      let s = performance.now();
      a = await call(c, "get_document_section", {
        doc_id: "hr-salary-bands",
        section_id: "band-structure",
      });
      restricted.push(performance.now() - s);
      s = performance.now();
      b = await call(c, "get_document_section", { doc_id: "made-up", section_id: "x" });
      missing.push(performance.now() - s);
    }
    expect(a).toEqual(b);
    expect(a).toEqual({ isError: true, content: [{ type: "text", text: NOT_FOUND_MESSAGE }] });
    const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[10]!;
    expect(Math.abs(median(restricted) - median(missing))).toBeLessThan(20);
    await c.close();
  });

  it("M5/A5: no key gives 401 before MCP handling", async () => {
    const res = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "x", version: "1" },
        },
      }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("M6/A6: invalid and revoked keys get identical 401s", async () => {
    const post = (key: string) =>
      fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "x-api-key": key,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    const a = await post("ska_" + "B".repeat(43));
    const b = await post(t.keys.revoked);
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(await a.json()).toEqual(await b.json());
  });

  it("M7: hr can read the salary bands", async () => {
    const c = await connect(t.keys.hr);
    const out = await call(c, "get_document_section", {
      doc_id: "hr-salary-bands",
      section_id: "band-structure",
    });
    expect(out.isError).toBeFalsy();
    expect(out.structuredContent!.text as string).toContain("90,000 to 130,000");
    await c.close();
  });

  it("search returns the generic text when nothing is visible", async () => {
    const c = await connect(t.keys.general);
    const out = await call(c, "search_knowledge", { query: "zzzzqqqq" });
    if ((out.structuredContent!.results as unknown[]).length === 0) {
      expect(out.isError).toBeFalsy();
      expect(out.content[0]?.text).toBe(NOT_FOUND_MESSAGE);
    }
    await c.close();
  });

  it("GET /mcp is not allowed", async () => {
    const res = await fetch(`${server.url}/mcp`, { headers: { "x-api-key": t.keys.hr } });
    expect(res.status).toBe(405);
  });

  it("M8: audit has one entry per call and nothing sensitive", async () => {
    const entries = t.sink.entries.filter((e) => e.channel === "mcp-http");
    expect(entries.length).toBeGreaterThan(0);
    const log = t.sink.lines.join("\n");
    for (const k of Object.values(t.keys)) expect(log).not.toContain(k);
    for (const e of entries.filter((x) => x.team === "finance" || x.team === "general")) {
      expect(e.doc_ids.some((d) => d.startsWith("hr-"))).toBe(false);
    }
    const unauthorized = entries.filter((e) => e.outcome === "unauthorized");
    expect(unauthorized.length).toBe(3);
    expect(unauthorized.every((e) => e.key_id === null && e.tool === null)).toBe(true);
    expect(
      entries
        .filter((e) => e.tool === "get_document_section" && e.team === "finance")
        .every((e) => e.outcome === "not_found" && e.doc_ids.length === 0),
    ).toBe(true);
  });
});

describe("MCP over stdio", () => {
  it("M9: refuses to start without a valid key", () => {
    const res = spawnSync(process.execPath, ["--import", "tsx", "src/mcp/stdio.ts"], {
      env: {
        ...process.env,
        OPENROUTER_API_KEY: "sk-or-test",
        SKA_API_KEY: "",
        API_KEYS_PATH: "./config/api-keys.json",
      },
      encoding: "utf8",
      timeout: 30000,
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("unauthorized");
    expect(res.stdout).toBe("");
  });
});
