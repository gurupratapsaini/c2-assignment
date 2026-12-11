import { randomUUID } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AuditLogger } from "../audit/audit-logger.js";
import type { Channel, Tool } from "../audit/types.js";
import { UNAUTHORIZED_BODY } from "../domain/constants.js";
import type { Principal } from "../domain/types.js";
import type { ApiKeyStore } from "./api-keys.js";

declare module "express-serve-static-core" {
  interface Request {
    principal?: Principal;
    requestId: string;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Uses the incoming X-Request-Id if it is a UUID, otherwise a new one. */
export function requestIdMiddleware(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const incoming = req.header("x-request-id");
    req.requestId = incoming && UUID.test(incoming) ? incoming : randomUUID();
    res.setHeader("X-Request-Id", req.requestId);
    next();
  };
}

/** `x-api-key` header, else `Authorization: Bearer <key>`, else undefined. */
export function extractKey(req: Request): string | undefined {
  const header = req.header("x-api-key");
  if (header) return header;
  const m = /^Bearer\s+(\S+)$/i.exec(req.header("authorization") ?? "");
  return m?.[1];
}

export function authMiddleware(
  keys: ApiKeyStore,
  audit: AuditLogger,
  channel: Channel,
  tool: Tool | null,
): RequestHandler {
  return (req, res, next) => {
    const principal = keys.resolve(extractKey(req));
    if (!principal) {
      // Same status, headers and body for missing, malformed, unknown and revoked keys.
      audit
        .begin({ request_id: req.requestId, channel, tool, principal: null, query: null })
        .end({ outcome: "unauthorized" });
      res.status(401).set("WWW-Authenticate", "ApiKey").json(UNAUTHORIZED_BODY);
      return;
    }
    req.principal = principal;
    next();
  };
}
