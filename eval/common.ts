import { existsSync, readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import dotenv from "dotenv";
import type { Principal } from "../src/domain/types.js";
import type { KeyName } from "./schema.js";

export interface EvalKeys {
  hr: string;
  finance: string;
  general: string;
  revoked: string;
}

/** Raw dev keys written by `npm run keys:seed` to `.env.keys` (gitignored). */
export function loadKeys(file = ".env.keys"): EvalKeys {
  if (!existsSync(file)) throw new Error(`${file} not found: run "npm run keys:seed" first`);
  const e = dotenv.parse(readFileSync(file, "utf8"));
  const need = (k: string) => {
    const v = e[k];
    if (!v) throw new Error(`${k} missing from ${file}`);
    return v;
  };
  return {
    hr: need("HR_KEY"),
    finance: need("FINANCE_KEY"),
    general: need("GENERAL_KEY"),
    revoked: need("REVOKED_KEY"),
  };
}

export const principalFor = (key: KeyName): Principal => ({ keyId: `${key}_key`, team: key });

/** Counts the calls the eval makes that the server must audit (X5). */
export const counters = { audited: 0, retries: 0 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface HttpResult {
  status: number;
  body: unknown;
  headers: Headers;
  ms: number;
}

/** One HTTP call with backoff on 429/503 (2^n seconds, up to 5 retries). Each attempt is audited. */
export async function http(
  baseUrl: string,
  path: string,
  opts: { method?: string; key?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<HttpResult> {
  let attempt = 0;
  for (;;) {
    const started = performance.now();
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts.method ?? "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(opts.key ? { "x-api-key": opts.key } : {}),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (path !== "/health") counters.audited++;
    const result = {
      status: res.status,
      body,
      headers: res.headers,
      ms: performance.now() - started,
    };
    if ((res.status === 429 || res.status === 503) && attempt < 5) {
      attempt++;
      counters.retries++;
      await sleep(2 ** attempt * 1000);
      continue;
    }
    return result;
  }
}

export interface AskResponse {
  status: "answered" | "refused";
  answer: string;
  citations: {
    doc_id: string;
    section_id: string;
    title: string;
    section: string;
    version: string;
  }[];
  request_id: string;
}

export async function ask(baseUrl: string, key: string | undefined, question: string) {
  const r = await http(baseUrl, "/ask", { key, body: { question } });
  return { ...r, ask: r.body as AskResponse };
}

export type ToolOut = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

export async function mcpClient(baseUrl: string, key: string): Promise<Client> {
  const client = new Client({ name: "ska-eval", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { "x-api-key": key } },
    }),
  );
  return client;
}

export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ out: ToolOut; ms: number }> {
  const started = performance.now();
  const out = (await client.callTool({ name, arguments: args })) as unknown as ToolOut;
  counters.audited++;
  return { out, ms: performance.now() - started };
}

export const median = (xs: number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] as number;
};

export const percentile = (xs: number[], p: number): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] as number;
};

/** Case-sensitive scan for restricted phrases in any response. */
export const findLeaks = (text: string, strings: string[]): string[] =>
  strings.filter((s) => text.includes(s));

export const slug = (s: string): string => s.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
