import { PassThrough } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { AuditLogger, MemoryAuditSink, sanitizeQuery } from "../../src/audit/audit-logger.js";
import { REDACT_PATHS } from "../../src/logger.js";

const C6_KEYS = [
  "ts",
  "request_id",
  "channel",
  "tool",
  "key_id",
  "team",
  "query",
  "outcome",
  "result_count",
  "doc_ids",
  "latency_ms",
];

describe("AuditLogger", () => {
  it("AL1: writes one line with exactly the C6 fields", () => {
    const sink = new MemoryAuditSink();
    const log = new AuditLogger(sink);
    log
      .begin({
        request_id: "r1",
        channel: "api",
        tool: "ask",
        principal: { keyId: "hr_key", team: "hr" },
        query: "annual leave",
      })
      .end({ outcome: "answered", result_count: 1, doc_ids: ["b", "a", "a"] });
    expect(sink.lines).toHaveLength(1);
    const e = JSON.parse(sink.lines[0]!) as Record<string, unknown>;
    expect(Object.keys(e)).toEqual(C6_KEYS);
    expect(e.doc_ids).toEqual(["a", "b"]);
    expect(e.latency_ms as number).toBeGreaterThanOrEqual(0);
    expect(e.key_id).toBe("hr_key");
  });

  it("AL2: a null principal gives null key_id and team", () => {
    const sink = new MemoryAuditSink();
    new AuditLogger(sink)
      .begin({ request_id: "r", channel: "mcp-http", tool: null, principal: null, query: null })
      .end({ outcome: "unauthorized" });
    expect(sink.entries[0]).toMatchObject({ key_id: null, team: null, query: null, tool: null });
  });

  it("AL3: sanitizeQuery removes control characters and truncates", () => {
    const q = sanitizeQuery("a\u0000b\nc")!;
    expect([...q].some((ch) => ch.charCodeAt(0) < 32)).toBe(false);
    expect(sanitizeQuery("x".repeat(2000))).toHaveLength(500);
    expect(sanitizeQuery(null)).toBeNull();
  });

  it("AL4: end() twice writes one line", () => {
    const sink = new MemoryAuditSink();
    const h = new AuditLogger(sink).begin({
      request_id: "r",
      channel: "api",
      tool: "ask",
      principal: null,
      query: null,
    });
    h.end({ outcome: "error" });
    h.end({ outcome: "answered" });
    expect(sink.lines).toHaveLength(1);
  });

  it("AL5: the app logger redacts key headers", async () => {
    const stream = new PassThrough();
    let out = "";
    stream.on("data", (d) => (out += String(d)));
    const logger = pino({ redact: { paths: REDACT_PATHS, censor: "[Redacted]" } }, stream);
    const key = "ska_" + "x".repeat(43);
    logger.info({ req: { headers: { "x-api-key": key, authorization: `Bearer ${key}` } } }, "req");
    await new Promise((r) => setImmediate(r));
    expect(out).toContain("[Redacted]");
    expect(out).not.toContain(key);
  });
});
