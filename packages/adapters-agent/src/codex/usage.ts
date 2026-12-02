import type { Usage } from "@kdsah-hq/shared";
import { readJsonLines, type JsonLine } from "../usage/jsonl.js";

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

/** How far before a resume offset to look for the model and the last running total. */
const LOOK_BACK = 64 * 1024;

interface State {
  model: string;
  lastTotal: number | undefined;
}

/** Applies one rollout line to the state; returns the usage it adds, if any. */
const step = (state: State, line: JsonLine): Usage | undefined => {
  const entry = record(line.value);
  const payload = record(entry?.payload);
  if (entry?.type === "turn_context" && typeof payload?.model === "string") {
    state.model = payload.model;
    return undefined;
  }
  if (entry?.type !== "event_msg" || payload?.type !== "token_count") return undefined;
  const info = record(payload.info);
  const last = record(info?.last_token_usage);
  if (info === undefined || last === undefined) return undefined;
  const total = count(record(info.total_token_usage)?.total_tokens);
  if (total !== 0 && total === state.lastTotal) return undefined; // a repeat with rate-limit data only
  state.lastTotal = total;
  const input = count(last.input_tokens);
  const cached = Math.min(count(last.cached_input_tokens), input);
  return {
    model: state.model,
    inputTokens: input - cached,
    outputTokens: count(last.output_tokens),
    cacheRead: cached,
    cacheWrite: 0,
  };
};

/**
 * Token usage from a Codex session rollout (`transcript_path`, ADR 0016): one entry per `token_count`
 * event with usage, from its `last_token_usage`. OpenAI counts cached input inside `input_tokens` and
 * reasoning inside `output_tokens`, so input is split into fresh input and cache reads. Codex repeats a
 * `token_count` when only rate-limit data changed: an event whose running total did not move is counted
 * once — also across calls: when resuming, the model and the last total are recovered from the lines
 * just before the offset. This format is not in Codex's docs; the fixtures follow its source and are
 * re-recorded at the gate run (OQ-10).
 */
export const parseCodexUsage = (
  transcriptPath: string,
  sinceOffset: number,
  maxRead?: number,
): { usage: Usage[]; nextOffset: number } => {
  const state: State = { model: "codex", lastTotal: undefined };
  if (sinceOffset > 0) {
    const from = Math.max(0, sinceOffset - LOOK_BACK);
    const before = readJsonLines(transcriptPath, from, sinceOffset - from);
    for (const line of before.lines) if (line.end <= sinceOffset) step(state, line);
  }
  const { lines, nextOffset } = readJsonLines(transcriptPath, sinceOffset, maxRead);
  const usage: Usage[] = [];
  for (const line of lines) {
    const added = step(state, line);
    if (added !== undefined) usage.push(added);
  }
  return { usage, nextOffset };
};
