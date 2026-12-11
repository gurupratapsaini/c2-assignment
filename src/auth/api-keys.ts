import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { z } from "zod";
import type { Principal, Team } from "../domain/types.js";

const KEY_FORMAT = /^ska_[A-Za-z0-9_-]{43}$/;

const KeyRecordSchema = z.object({
  name: z.string().min(1),
  team: z.enum(["hr", "finance", "general"]),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  active: z.boolean(),
  created_at: z.string().optional(),
});
const KeyFileSchema = z.object({ keys: z.array(KeyRecordSchema) });

export type KeyRecord = z.infer<typeof KeyRecordSchema>;

export function hashKey(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** "ska_" + base64url(32 random bytes) = 4 + 43 characters. */
export function generateKey(): string {
  return `ska_${randomBytes(32).toString("base64url")}`;
}

export function parseKeyFile(text: string): KeyRecord[] {
  const { keys } = KeyFileSchema.parse(JSON.parse(text));
  const names = new Set<string>();
  const hashes = new Set<string>();
  for (const k of keys) {
    if (names.has(k.name)) throw new Error(`duplicate key name: ${k.name}`);
    if (hashes.has(k.sha256)) throw new Error(`duplicate key hash for: ${k.name}`);
    names.add(k.name);
    hashes.add(k.sha256);
  }
  return keys;
}

export interface ApiKeyStoreOptions {
  /** Minimum ms between stat() calls of the key file. Default 1000. */
  reloadIntervalMs?: number;
  onWarning?: (msg: string) => void;
  now?: () => number;
}

export class ApiKeyStore {
  private byHash = new Map<string, KeyRecord>();
  private mtimeMs = 0;
  private lastCheck = 0;

  private constructor(
    private readonly path: string,
    private readonly opts: ApiKeyStoreOptions,
  ) {}

  static fromFile(path: string, opts: ApiKeyStoreOptions = {}): ApiKeyStore {
    const store = new ApiKeyStore(path, opts);
    store.load(); // throws on invalid content: fail at startup
    store.lastCheck = (opts.now ?? Date.now)();
    return store;
  }

  private load(): void {
    const records = parseKeyFile(readFileSync(this.path, "utf8"));
    this.byHash = new Map(records.map((r) => [r.sha256, r]));
    this.mtimeMs = statSync(this.path).mtimeMs;
  }

  /** Re-reads the file if its mtime changed. At most one stat() per interval. */
  private maybeReload(): void {
    const now = (this.opts.now ?? Date.now)();
    if (now - this.lastCheck < (this.opts.reloadIntervalMs ?? 1000)) return;
    this.lastCheck = now;
    try {
      if (statSync(this.path).mtimeMs !== this.mtimeMs) this.load();
    } catch {
      this.opts.onWarning?.("api key file could not be reloaded; keeping the last good state");
    }
  }

  resolve(raw: string | undefined | null): Principal | null {
    this.maybeReload();
    if (typeof raw !== "string" || !KEY_FORMAT.test(raw)) return null;
    const record = this.byHash.get(hashKey(raw));
    if (!record || !record.active) return null;
    return { keyId: record.name, team: record.team as Team };
  }
}
