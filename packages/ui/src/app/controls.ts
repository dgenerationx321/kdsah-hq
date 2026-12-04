import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { ApiError } from "../data/api.js";
import type { Hq, HqState } from "../data/store.js";

/**
 * Page state the hotkeys, the palette and the buttons share (ADR 0050): which dialog is open, the agent
 * picked with `1`–`9`, and each project's pause / resume in flight or refused. Nothing here is data
 * from HQ; that stays in the data store.
 */
export interface UiState {
  palette: boolean;
  emergency: boolean;
  /** Per project: the selected agent's id. */
  selected: Readonly<Record<string, string>>;
  /** Per project: a pause / resume in flight, or why the last one was refused. */
  run: Readonly<Record<string, { busy: boolean; error?: { message: string; fix?: string } }>>;
}

export const ui = createStore<UiState>(() => ({
  palette: false,
  emergency: false,
  selected: {},
  run: {},
}));

export const useUi = <T>(select: (state: UiState) => T): T => useStore(ui, select);

export const openPalette = (open = true): void => {
  ui.setState({ palette: open });
};
export const openEmergency = (open = true): void => {
  ui.setState({ emergency: open });
};
export const selectAgent = (projectId: string, agentId: string): void => {
  ui.setState((s) => ({ selected: { ...s.selected, [projectId]: agentId } }));
};

export interface RunStatus {
  status: "active" | "paused";
  reason?: "user" | "emergency" | "budget";
}

/** Whether a project runs: live from its stream once open, else from the project list. */
export const runStatusOf = (s: HqState, projectId: string): RunStatus => {
  const state = s.connections[projectId]?.state;
  if (state !== undefined) {
    const live = state.projectStatus.current;
    return live === undefined
      ? { status: "active" }
      : { status: live.status, ...(live.reason === undefined ? {} : { reason: live.reason }) };
  }
  return {
    status: s.projects.find((p) => p.id === projectId)?.status === "paused" ? "paused" : "active",
  };
};

/**
 * Pauses or resumes a project (§2.3). The page changes when the daemon's event arrives; a refusal (a
 * spent budget, ADR 0032) is kept for the project's buttons to show.
 */
export const setRunning = async (hq: Hq, projectId: string, running: boolean): Promise<void> => {
  const api = hq.api();
  if (api === undefined || ui.getState().run[projectId]?.busy === true) return;
  ui.setState((s) => ({ run: { ...s.run, [projectId]: { busy: true } } }));
  let error: { message: string; fix?: string } | undefined;
  try {
    await api.send(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/${running ? "resume" : "pause"}`,
    );
  } catch (e) {
    error =
      e instanceof ApiError
        ? { message: e.message, ...(e.fix === undefined ? {} : { fix: e.fix }) }
        : { message: e instanceof Error ? e.message : String(e) };
  }
  ui.setState((s) => ({
    run: { ...s.run, [projectId]: { busy: false, ...(error === undefined ? {} : { error }) } },
  }));
  void hq.refreshProjects();
};

/** Flips one project: paused → resume, running → pause. */
export const toggleRunning = (hq: Hq, projectId: string): Promise<void> =>
  setRunning(hq, projectId, runStatusOf(hq.store.getState(), projectId).status === "paused");

/**
 * Pause / resume all (the Lobby): if any project runs, pause every running one; otherwise resume every
 * paused one.
 */
export const toggleAll = async (hq: Hq): Promise<void> => {
  const s = hq.store.getState();
  const running = s.projects.filter((p) => runStatusOf(s, p.id).status === "active");
  const targets = running.length > 0 ? running : s.projects;
  await Promise.all(targets.map((p) => setRunning(hq, p.id, running.length === 0)));
};

/** Whether any project runs (the Lobby's pause / resume all label). */
export const anyRunning = (s: HqState): boolean =>
  s.projects.some((p) => runStatusOf(s, p.id).status === "active");
