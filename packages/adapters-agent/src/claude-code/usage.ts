import type { Usage } from "@kdsah-hq/shared";
import { readJsonLines } from "../usage/jsonl.js";

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

/**
 * Token usage from a Claude Code transcript (§1.14): one entry per assistant message. Claude Code logs
 * one line per content block of a streamed response, all with the same message id and a growing
 * usage, so the last line of each message id wins. Returns where to resume.
 */
export const parseClaudeUsage = (
  transcriptPath: string,
  sinceOffset: number,
): { usage: Usage[]; nextOffset: number } => {
  const { values, nextOffset } = readJsonLines(transcriptPath, sinceOffset);
  const byMessage = new Map<string, Usage>();
  let anonymous = 0;
  for (const value of values) {
    const line = record(value);
    if (line?.type !== "assistant") continue;
    const message = record(line.message);
    const usage = record(message?.usage);
    if (message === undefined || usage === undefined || typeof message.model !== "string") continue;
    const id = typeof message.id === "string" ? message.id : `#${String((anonymous += 1))}`;
    byMessage.delete(id); // keep the map in order of each message's last line
    byMessage.set(id, {
      model: message.model,
      inputTokens: count(usage.input_tokens),
      outputTokens: count(usage.output_tokens),
      cacheRead: count(usage.cache_read_input_tokens),
      cacheWrite: count(usage.cache_creation_input_tokens),
    });
  }
  return { usage: [...byMessage.values()], nextOffset };
};
