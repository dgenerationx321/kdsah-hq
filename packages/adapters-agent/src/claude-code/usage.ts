import type { Usage } from "@kdsah-hq/shared";
import { readJsonLines } from "../usage/jsonl.js";

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

interface MessageUsage {
  id: string;
  usage: Usage;
  /** Where the message's first line starts (to resume there if it is not finished yet). */
  start: number;
  finished: boolean;
}

/**
 * Token usage from a Claude Code transcript (§1.14): one entry per assistant message. Claude Code logs
 * one line per content block of a streamed response, all with the same message id and a growing
 * usage, so the last line of each message wins. The newest message is held back until it is finished
 * (a `stop_reason`, or a later message), and the cursor stays at its first line — so a message whose
 * lines straddle two calls is counted once. `<synthetic>` entries (local errors) carry no usage.
 */
export const parseClaudeUsage = (
  transcriptPath: string,
  sinceOffset: number,
  maxRead?: number,
): { usage: Usage[]; nextOffset: number } => {
  const { lines, nextOffset } = readJsonLines(transcriptPath, sinceOffset, maxRead);
  const messages: MessageUsage[] = [];
  let anonymous = 0;
  for (const line of lines) {
    const entry = record(line.value);
    if (entry?.type !== "assistant") continue;
    const message = record(entry.message);
    const usage = record(message?.usage);
    if (message === undefined || usage === undefined || typeof message.model !== "string") continue;
    if (message.model === "<synthetic>") continue;
    const id = typeof message.id === "string" ? message.id : `#${String((anonymous += 1))}`;
    const last = messages.at(-1);
    const current: Usage = {
      model: message.model,
      inputTokens: count(usage.input_tokens),
      outputTokens: count(usage.output_tokens),
      cacheRead: count(usage.cache_read_input_tokens),
      cacheWrite: count(usage.cache_creation_input_tokens),
    };
    const finished = typeof message.stop_reason === "string";
    if (last?.id === id) {
      last.usage = current;
      last.finished ||= finished;
    } else {
      if (last !== undefined) last.finished = true; // a later message means the earlier one is done
      messages.push({ id, usage: current, start: line.start, finished });
    }
  }
  const pending = messages.at(-1);
  if (pending !== undefined && !pending.finished) {
    return { usage: messages.slice(0, -1).map((m) => m.usage), nextOffset: pending.start };
  }
  return { usage: messages.map((m) => m.usage), nextOffset };
};
