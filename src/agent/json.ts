import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { Logger } from "pino";
import type { z } from "zod";

/** Pulls the first JSON object out of model output, tolerating think blocks, fences and prose. */
export function extractJson(text: string): unknown | undefined {
  let t = text;
  // 1. Drop reasoning blocks (closed, then unclosed).
  t = t.replace(/<(think|reasoning)>[\s\S]*?<\/\1>/gi, "");
  if (/<(think|reasoning)>/i.test(t)) {
    const lastClose = Math.max(
      t.toLowerCase().lastIndexOf("</think>"),
      t.toLowerCase().lastIndexOf("</reasoning>"),
    );
    t =
      lastClose >= 0
        ? t.slice(t.indexOf(">", lastClose) + 1)
        : t.replace(/<(think|reasoning)>[\s\S]*$/i, "");
  }
  t = t.replace(/<\/(think|reasoning)>/gi, "");
  // 2. Prefer the contents of a fenced block.
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence && fence[1] !== undefined && fence[1].includes("{")) t = fence[1];
  // 3. First balanced {...}, honouring strings and escapes.
  const start = t.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const slice = t.slice(start, i + 1);
        try {
          return JSON.parse(slice);
        } catch {
          // 4. Remove trailing commas and try once more.
          try {
            return JSON.parse(slice.replace(/,\s*([}\]])/g, "$1"));
          } catch {
            return undefined;
          }
        }
      }
    }
  }
  return undefined;
}

function contentToString(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        const p = part as { type?: string; text?: unknown };
        return p.type === "text" || p.type === undefined ? String(p.text ?? "") : "";
      })
      .join("");
  }
  return "";
}

const RETRY_REMINDER =
  "Your previous reply was not valid JSON for the required schema. Reply with only the JSON object, no other text.";

export async function invokeJson<T>(
  llm: BaseChatModel,
  messages: BaseMessage[],
  schema: z.ZodType<T>,
  fallback: T,
  opts: { label: string; logger?: Logger } = { label: "llm" },
): Promise<{ value: T; usedFallback: boolean; attempts: 1 | 2 }> {
  let convo = messages;
  for (const attempt of [1, 2] as const) {
    // LlmUnavailableError and aborts propagate; only malformed output is retried.
    const reply = await llm.invoke(convo);
    const parsed = schema.safeParse(extractJson(contentToString(reply.content)));
    if (parsed.success) return { value: parsed.data, usedFallback: false, attempts: attempt };
    convo = [...messages, new HumanMessage(RETRY_REMINDER)];
  }
  // The model output is never logged: it might quote document text.
  opts.logger?.warn(
    { label: opts.label, attempts: 2 },
    "llm output not valid JSON; using fallback",
  );
  return { value: fallback, usedFallback: true, attempts: 2 };
}
