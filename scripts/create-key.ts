import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { generateKey, hashKey, parseKeyFile, type KeyRecord } from "../src/auth/api-keys.js";

const TEAMS = ["hr", "finance", "general"] as const;

export function readKeys(file: string): KeyRecord[] {
  return existsSync(file) ? parseKeyFile(readFileSync(file, "utf8")) : [];
}

export function writeKeys(file: string, keys: KeyRecord[]): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ keys }, null, 2) + "\n");
  renameSync(tmp, file);
}

/** Creates a key, stores only its hash, and returns the raw key (shown once). */
export function createKey(opts: {
  file: string;
  name: string;
  team: (typeof TEAMS)[number];
  envFile?: string;
  date?: string;
}): string {
  const keys = readKeys(opts.file);
  if (keys.some((k) => k.name === opts.name)) throw new Error(`key "${opts.name}" already exists`);
  const raw = generateKey();
  keys.push({
    name: opts.name,
    team: opts.team,
    sha256: hashKey(raw),
    active: true,
    created_at: opts.date ?? new Date().toISOString().slice(0, 10),
  });
  writeKeys(opts.file, keys);
  if (opts.envFile) appendFileSync(opts.envFile, `${opts.name.toUpperCase()}=${raw}\n`);
  return raw;
}

export function revokeKey(file: string, name: string): void {
  const keys = readKeys(file);
  const k = keys.find((x) => x.name === name);
  if (!k) throw new Error(`key "${name}" not found`);
  k.active = false;
  writeKeys(file, keys);
}

function arg(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

function main(): void {
  const args = process.argv.slice(2);
  const file = arg(args, "--file") ?? "config/api-keys.json";
  const name = arg(args, "--name");
  if (!name)
    throw new Error(
      "usage: keys:create -- --name <name> --team <hr|finance|general> [--revoke] [--file f] [--env-file f]",
    );
  if (args.includes("--revoke")) {
    revokeKey(file, name);
    console.log(`Revoked ${name}`);
    return;
  }
  const team = arg(args, "--team");
  if (!team || !(TEAMS as readonly string[]).includes(team)) {
    throw new Error(`--team must be one of: ${TEAMS.join(", ")}`);
  }
  const raw = createKey({
    file,
    name,
    team: team as (typeof TEAMS)[number],
    envFile: arg(args, "--env-file"),
  });
  console.log(`Created ${name} (${team}). Raw key, shown once:\n${raw}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
