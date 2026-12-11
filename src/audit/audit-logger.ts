import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { QUERY_LOG_MAX_CHARS } from "../domain/constants.js";
import type { Principal } from "../domain/types.js";
import type { AuditEntry, Channel, Outcome, Tool } from "./types.js";

export interface AuditSink {
  write(line: string): void;
}

export class FileAuditSink implements AuditSink {
  constructor(private readonly filePath: string) {
    mkdirSync(path.dirname(filePath), { recursive: true });
  }
  write(line: string): void {
    // A synchronous append keeps lines whole and in order; the volume is small.
    appendFileSync(this.filePath, line + "\n");
  }
}

export class MemoryAuditSink implements AuditSink {
  readonly lines: string[] = [];
  write(line: string): void {
    this.lines.push(line);
  }
  get entries(): AuditEntry[] {
    return this.lines.map((l) => JSON.parse(l) as AuditEntry);
  }
}

/** Trim, drop control characters, cut to QUERY_LOG_MAX_CHARS. */
export function sanitizeQuery(q: string | null): string | null {
  if (q === null) return null;
  const cleaned = [...q]
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127 ? " " : ch;
    })
    .join("");
  return cleaned.trim().slice(0, QUERY_LOG_MAX_CHARS);
}

export interface AuditHandle {
  end(result: {
    outcome: Outcome;
    result_count?: number;
    doc_ids?: string[];
    rerank_fallback?: boolean;
    rewrites?: number;
    error_code?: string;
  }): void;
}

export class AuditLogger {
  constructor(
    private readonly sink: AuditSink,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  begin(base: {
    request_id: string;
    channel: Channel;
    tool: Tool | null;
    principal: Principal | null;
    query: string | null;
  }): AuditHandle {
    const started = this.clock();
    let done = false;
    return {
      end: (result) => {
        if (done) return;
        done = true;
        const ended = this.clock();
        const entry: AuditEntry = {
          ts: ended.toISOString(),
          request_id: base.request_id,
          channel: base.channel,
          tool: base.tool,
          key_id: base.principal?.keyId ?? null,
          team: base.principal?.team ?? null,
          query: sanitizeQuery(base.query),
          outcome: result.outcome,
          result_count: result.result_count ?? 0,
          doc_ids: [...new Set(result.doc_ids ?? [])].sort(),
          latency_ms: Math.max(0, ended.getTime() - started.getTime()),
        };
        if (result.rerank_fallback !== undefined) entry.rerank_fallback = result.rerank_fallback;
        if (result.rewrites !== undefined) entry.rewrites = result.rewrites;
        if (result.error_code !== undefined) entry.error_code = result.error_code;
        this.sink.write(JSON.stringify(entry));
      },
    };
  }
}
