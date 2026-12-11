import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import dotenv from "dotenv";
import pino from "pino";
import { AuditLogger, FileAuditSink } from "../audit/audit-logger.js";
import { ApiKeyStore } from "../auth/api-keys.js";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../logger.js";
import { createKnowledgeStack } from "../server.js";
import { createMcpServer } from "./server.js";

/** stdout is the MCP channel: everything else goes to stderr. */
async function main(): Promise<void> {
  if (existsSync(".env")) dotenv.config({ quiet: true });
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL, pino.destination(2));
  const keys = ApiKeyStore.fromFile(env.API_KEYS_PATH, { reloadIntervalMs: 0 });
  const resolve = () => keys.resolve(process.env.SKA_API_KEY);
  const principal = resolve();
  if (!principal) {
    process.stderr.write("unauthorized: set SKA_API_KEY to a valid key\n");
    process.exit(1);
  }
  const { knowledge } = await createKnowledgeStack(env, { logger });
  const audit = new AuditLogger(new FileAuditSink(env.AUDIT_LOG_PATH));
  const server = createMcpServer({
    knowledge,
    audit,
    principal,
    channel: "mcp-stdio",
    revalidate: resolve,
    logger,
  });
  await server.connect(new StdioServerTransport());
  logger.info({ key_id: principal.keyId }, "mcp stdio server ready");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    process.stderr.write(`startup failed: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
