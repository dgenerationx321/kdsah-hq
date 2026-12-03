import type { Projection, SpecRow, SpecState, StoredEvent } from "@kdsah-hq/shared";

export type { SpecRow, SpecState } from "@kdsah-hq/shared";

const EMPTY: SpecRow = { inputs: [], status: "none", version: 0, questions: [] };

/**
 * The project's input and spec (ADR 0039), under `current`: the documents ingested, and the spec's
 * fate — waiting for approval 1, approved, or sent back to the lead.
 */
export const specProjection: Projection<SpecState> = {
  name: "spec",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    const row = state.current ?? EMPTY;
    switch (e.type) {
      case "prd.ingested":
        return {
          current: {
            ...row,
            inputs: [
              ...row.inputs.filter((i) => i.path !== e.path),
              { path: e.path, source: e.source, sha256: e.sha256 },
            ],
          },
        };
      case "spec.submitted":
        return {
          current: {
            ...row,
            status: "waiting",
            version: e.version,
            path: e.path,
            actionId: e.actionId,
            questions: e.questions,
          },
        };
      case "spec.approved":
        return { current: { ...row, status: "approved", path: e.path } };
      case "action.resolved":
        return row.actionId === e.actionId && e.resolution === "denied"
          ? { current: { ...row, status: "sent_back" } }
          : state;
      default:
        return state;
    }
  },
};
