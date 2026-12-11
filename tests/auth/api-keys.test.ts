import { mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ApiKeyStore, generateKey, hashKey } from "../../src/auth/api-keys.js";
import { createKey, revokeKey } from "../../scripts/create-key.js";

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "ska-keys-"));
  const file = path.join(dir, "api-keys.json");
  const hr = createKey({ file, name: "hr_key", team: "hr" });
  const finance = createKey({ file, name: "finance_key", team: "finance" });
  const revoked = createKey({ file, name: "revoked_key", team: "finance" });
  revokeKey(file, "revoked_key");
  return { file, hr, finance, revoked };
}

describe("ApiKeyStore", () => {
  it("A1: a valid key resolves to its principal", () => {
    const { file, hr } = setup();
    expect(ApiKeyStore.fromFile(file).resolve(hr)).toEqual({ keyId: "hr_key", team: "hr" });
  });

  it("A2: missing, malformed and unknown keys give null", () => {
    const { file } = setup();
    const store = ApiKeyStore.fromFile(file);
    for (const k of [undefined, null, "", "abc", generateKey(), "ska_" + "A".repeat(42)]) {
      expect(store.resolve(k)).toBeNull();
    }
  });

  it("A3: a revoked key gives null", () => {
    const { file, revoked } = setup();
    expect(ApiKeyStore.fromFile(file).resolve(revoked)).toBeNull();
  });

  it("A4: revocation takes effect after the file changes", () => {
    const { file, hr } = setup();
    let now = 1_000_000;
    const store = ApiKeyStore.fromFile(file, { now: () => now });
    expect(store.resolve(hr)?.keyId).toBe("hr_key");
    revokeKey(file, "hr_key");
    const future = new Date(Date.now() + 5000);
    utimesSync(file, future, future); // make sure mtime differs
    now += 2000;
    expect(store.resolve(hr)).toBeNull();
  });

  it("A5: a duplicate name makes fromFile throw", () => {
    const { file } = setup();
    const data = JSON.parse(readFileSync(file, "utf8")) as { keys: { name: string }[] };
    data.keys.push({ ...data.keys[0]!, ...{ sha256: hashKey("other") } } as never);
    writeFileSync(file, JSON.stringify(data));
    expect(() => ApiKeyStore.fromFile(file)).toThrow(/duplicate/);
  });

  it("A6: the committed key file holds no raw keys", () => {
    const text = readFileSync("config/api-keys.json", "utf8");
    expect(text).not.toMatch(/ska_[A-Za-z0-9_-]{43}/);
    expect(statSync("config/api-keys.json").size).toBeGreaterThan(0);
  });

  it("keeps the last good state if a reload fails", () => {
    const { file, hr } = setup();
    let now = 1_000_000;
    const warnings: string[] = [];
    const store = ApiKeyStore.fromFile(file, {
      now: () => now,
      onWarning: (m) => warnings.push(m),
    });
    writeFileSync(file, "{ not json");
    const future = new Date(Date.now() + 5000);
    utimesSync(file, future, future);
    now += 2000;
    expect(store.resolve(hr)?.keyId).toBe("hr_key");
    expect(warnings).toHaveLength(1);
  });

  it("generated keys match the documented format", () => {
    expect(generateKey()).toMatch(/^ska_[A-Za-z0-9_-]{43}$/);
  });
});
