import type { GateRunsState, Projection, StoredEvent } from "@kdsah-hq/shared";

export type { GateRunRow, GateRunsState } from "@kdsah-hq/shared";

/** Every gate run by its id (ADR 0030): started, then passed or failed once. */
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
      default:
        return state;
    }
  },
};
