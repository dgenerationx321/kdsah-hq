import type {
  CostRow,
  CostsState,
  Projection,
  StoredEvent,
  UsageOffsetsState,
} from "@kdsah-hq/shared";

export type { CostRow, CostsState, UsageOffsetRow, UsageOffsetsState } from "@kdsah-hq/shared";

const empty = (key: string, kind: CostRow["kind"]): CostRow => ({
  key,
  kind,
  inputTokens: 0,
  outputTokens: 0,
  cacheRead: 0,
  cacheWrite: 0,
  apiUsd: 0,
  equivalentUsd: 0,
  unpricedTokens: 0,
});

/**
 * Tokens and spend per agent, task, day (UTC), model and project, from `usage.recorded` (ADR 0032 §4;
 * per model since ADR 0055, for the Cost screen).
 */
export const costsProjection: Projection<CostsState> = {
  name: "costs",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type !== "usage.recorded") return state;
    const u = e.usage;
    const tokens = u.inputTokens + u.outputTokens + u.cacheRead + u.cacheWrite;
    const usd = u.usdEstimate;
    const api = e.mode === "api";
    const keys: [string, CostRow["kind"]][] = [
      [`agent:${e.agentId}`, "agent"],
      [`day:${e.at.slice(0, 10)}`, "day"],
      ["project", "project"],
      [`model:${u.model}`, "model"],
      ...(e.taskId === undefined
        ? []
        : [[`task:${e.taskId}`, "task"] as [string, CostRow["kind"]]]),
    ];
    const next: Record<string, CostRow> = { ...state };
    for (const [key, kind] of keys) {
      const row = next[key] ?? empty(key, kind);
      next[key] = {
        ...row,
        inputTokens: row.inputTokens + u.inputTokens,
        outputTokens: row.outputTokens + u.outputTokens,
        cacheRead: row.cacheRead + u.cacheRead,
        cacheWrite: row.cacheWrite + u.cacheWrite,
        apiUsd: row.apiUsd + (api ? (usd ?? 0) : 0),
        equivalentUsd: row.equivalentUsd + (api ? 0 : (usd ?? 0)),
        unpricedTokens: row.unpricedTokens + (usd === undefined ? tokens : 0),
      };
    }
    return next;
  },
};

/**
 * Each transcript (by canonical path) with the agent that claimed it and the offset read up to, so usage is
 * never counted twice and no other agent can claim it (ADR 0032 §2).
 */
export const usageOffsetsProjection: Projection<UsageOffsetsState> = {
  name: "usageOffsets",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (
      e.type !== "usage.recorded" ||
      e.transcriptPath === undefined ||
      e.nextOffset === undefined
    ) {
      return state;
    }
    return {
      ...state,
      [e.transcriptPath]: {
        agentId: e.agentId,
        transcriptPath: e.transcriptPath,
        offset: e.nextOffset,
      },
    };
  },
};
