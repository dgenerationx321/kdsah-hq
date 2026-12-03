import type { GateRunsState, Projection, StoredEvent } from "@kdsah-hq/shared";

export type { GateRunRow, GateRunsState } from "@kdsah-hq/shared";

/**
 * Every gate run by its id (ADR 0030): started, then passed or failed once; `gate.reset` marks a PR's
 * failed runs of one gate as no longer counting (ADR 0041).
 */
export const gateRunsProjection: Projection<GateRunsState> = {
  name: "gateRuns",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "gate.started":
        return {
          ...state,
          [e.runId]: {
            runId: e.runId,
            prNumber: e.prNumber,
            gate: e.gate,
            round: e.round,
            ...(e.agentId === undefined ? {} : { agentId: e.agentId }),
            ...(e.headSha === undefined ? {} : { headSha: e.headSha }),
            status: "running",
            startedAt: e.at,
            updatedAt: e.at,
          },
        };
      case "gate.passed":
      case "gate.failed": {
        const row = state[e.runId];
        // Checks record started and result together; a result without a start is still kept.
        const base = row ?? {
          runId: e.runId,
          prNumber: e.prNumber,
          gate: e.gate,
          round: e.round,
          startedAt: e.at,
        };
        return {
          ...state,
          [e.runId]: {
            ...base,
            status: e.type === "gate.passed" ? "passed" : "failed",
            report: e.report,
            updatedAt: e.at,
          },
        };
      }
      case "gate.cancelled":
        return Object.fromEntries(
          Object.entries(state).map(([id, run]) =>
            run.prNumber === e.prNumber && run.status === "running"
              ? [id, { ...run, status: "cancelled" as const, updatedAt: e.at }]
              : [id, run],
          ),
        );
      case "gate.reset":
        return Object.fromEntries(
          Object.entries(state).map(([id, run]) =>
            run.prNumber === e.prNumber && run.gate === e.gate && run.status === "failed"
              ? [id, { ...run, reset: true as const, updatedAt: e.at }]
              : [id, run],
          ),
        );
      default:
        return state;
    }
  },
};
