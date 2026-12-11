import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createKey, readKeys, revokeKey } from "./create-key.js";

const SEEDS = [
  { name: "hr_key", team: "hr" },
  { name: "finance_key", team: "finance" },
  { name: "general_key", team: "general" },
  { name: "revoked_key", team: "finance" },
] as const;

/** Creates the four eval keys that don't exist yet; raw keys go to `.env.keys` (gitignored). */
export function seedKeys(file = "config/api-keys.json", envFile = ".env.keys"): string[] {
  const existing = new Set(readKeys(file).map((k) => k.name));
  const created: string[] = [];
  for (const s of SEEDS) {
    if (existing.has(s.name)) continue;
    createKey({ file, name: s.name, team: s.team, envFile });
    if (s.name === "revoked_key") revokeKey(file, s.name);
    created.push(s.name);
  }
  return created;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const created = seedKeys();
  if (created.length === 0) {
    console.log(
      "All seed keys already exist. Delete config/api-keys.json and .env.keys to re-seed.",
    );
  } else {
    console.log(`Created: ${created.join(", ")}. Raw keys were written to .env.keys (gitignored).`);
    if (!existsSync(".env.keys") || readFileSync(".env.keys", "utf8").trim() === "") {
      console.error("warning: .env.keys is empty");
    }
  }
}
