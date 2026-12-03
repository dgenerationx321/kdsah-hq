import type { Projection, SettingsState, StoredEvent } from "@kdsah-hq/shared";

export type { SettingsRow, SettingsState } from "@kdsah-hq/shared";

/**
 * The project's settings (OQ-28, ADR 0043), under `current`: seeded from the committed files, then
 * changed by the user. `fileHash` remembers which files' values were last taken, so a later change to the
 * committed files is shown instead of applied.
 */
export const settingsProjection: Projection<SettingsState> = {
  name: "settings",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type !== "settings.changed") return state;
    const previous = state.current;
    const fileHash = e.fileHash ?? previous?.fileHash;
    return {
      current: {
        settings: e.settings,
        source: e.source,
        ...(fileHash === undefined ? {} : { fileHash }),
        changedAt: e.at,
      },
    };
  },
};
