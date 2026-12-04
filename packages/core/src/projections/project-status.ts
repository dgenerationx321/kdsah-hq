import type { Projection, ProjectStatusState, StoredEvent } from "@kdsah-hq/shared";

export type { ProjectStatusRow, ProjectStatusState } from "@kdsah-hq/shared";

/**
 * Whether the project runs (ADR 0049), under `current`: `project.paused` with its reason, then
 * `project.resumed`. No row means active since the project was created. The registry row changes in the
 * same call that appends these events; this projection lets every client see the status and its reason.
 */
export const projectStatusProjection: Projection<ProjectStatusState> = {
  name: "projectStatus",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type === "project.paused") {
      return { current: { status: "paused", reason: e.reason, since: e.at } };
    }
    if (e.type === "project.resumed") return { current: { status: "active", since: e.at } };
    return state;
  },
};
