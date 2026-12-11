import pino, { type Logger } from "pino";

export const REDACT_PATHS = [
  "req.headers.authorization",
  'req.headers["x-api-key"]',
  "*.apiKey",
  "*.OPENROUTER_API_KEY",
];

/** App logger with key redaction. Pass `destination` (e.g. `pino.destination(2)`) for stdio. */
export function createLogger(level = "info", destination?: pino.DestinationStream): Logger {
  return pino({ level, redact: { paths: REDACT_PATHS, censor: "[Redacted]" } }, destination);
}
