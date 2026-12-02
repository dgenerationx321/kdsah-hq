import type { Usage } from "@kdsah-hq/shared";
import { readJsonLines } from "../usage/jsonl.js";

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

/**
 * Token usage from a Codex session rollout (`transcript_path`, ADR 0016): one entry per `token_count`
 * event with usage, from its `last_token_usage`. OpenAI counts cached input inside `input_tokens` and
 * reasoning inside `output_tokens`, so input is split into fresh input and cache reads. Codex repeats a
 * `token_count` when only rate-limit data changed: an event whose running total did not move is counted
 * once. The model is the latest `turn_context`'s. This format is not in Codex's docs; the fixtures follow
 * its source and are re-recorded at the gate run (OQ-10).
 */
export const parseCodexUsage = (
  transcriptPath: string,
  sinceOffset: number,
  maxRead?: number,
): { usage: Usage[]; nextOffset: number } => {
  const { lines, nextOffset } = readJsonLines(transcriptPath, sinceOffset, maxRead);
  const usage: Usage[] = [];
  let model = "codex";
  let lastTotal: number | undefined;
  for (const line of lines) {
    const entry = record(line.value);
    const payload = record(entry?.payload);
    if (entry?.type === "turn_context" && typeof payload?.model === "string") {
      model = payload.model;
      continue;
    }
    if (entry?.type !== "event_msg" || payload?.type !== "token_count") continue;
    const info = record(payload.info);
    const last = record(info?.last_token_usage);
    if (info === undefined || last === undefined) continue;
    const total = count(record(info.total_token_usage)?.total_tokens);
    if (total !== 0 && total === lastTotal) continue; // a repeat with new rate-limit data only
    lastTotal = total;
    const input = count(last.input_tokens);
    const cached = Math.min(count(last.cached_input_tokens), input);
    usage.push({
      model,
      inputTokens: input - cached,
      outputTokens: count(last.output_tokens),
      cacheRead: cached,
      cacheWrite: 0,
    });
  }
  return { usage, nextOffset };
};
