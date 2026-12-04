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
  /** The agent drawer, while open (P3-07): which project's which agent. */
  drawer: { projectId: string; agentId: string } | null;
  /** Per project: a pause / resume in flight, or why the last one was refused. */
  run: Readonly<Record<string, RunAttempt>>;
}

export interface RunAttempt {
  busy: boolean;
  /** The status the last accepted request asked for, for a few seconds while the stream catches up. */
  expected?: { status: "active" | "paused"; until: number };
  /** Why the last request was refused, and the status the project had then. */
  error?: { message: string; fix?: string; whileStatus: "active" | "paused" };
}

export const ui = createStore<UiState>(() => ({
  palette: false,
  emergency: false,
  selected: {},
  drawer: null,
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
/** Selects an agent and opens its drawer on the current screen (Team, Home, `1`–`9`, the palette). */
export const openAgent = (projectId: string, agentId: string): void => {
  ui.setState((s) => ({
    selected: { ...s.selected, [projectId]: agentId },
    drawer: { projectId, agentId },
  }));
};
export const closeAgent = (): void => {
  ui.setState({ drawer: null });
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
 * spent budget, ADR 0032) is kept for the project's buttons to show while the status stays as it was.
 */
/** How long an accepted request's status is trusted over the stream (one event normally takes < 100 ms). */
const EXPECT_MS = 3_000;

export const setRunning = async (hq: Hq, projectId: string, running: boolean): Promise<void> => {
  const api = hq.api();
  if (api === undefined || ui.getState().run[projectId]?.busy === true) return;
  const before = runStatusOf(hq.store.getState(), projectId).status;
  ui.setState((s) => ({ run: { ...s.run, [projectId]: { busy: true } } }));
  let attempt: RunAttempt;
  try {
    await api.send(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/${running ? "resume" : "pause"}`,
    );
    attempt = {
      busy: false,
      expected: { status: running ? "active" : "paused", until: Date.now() + EXPECT_MS },
    };
  } catch (e) {
    const error =
      e instanceof ApiError
        ? { message: e.message, ...(e.fix === undefined ? {} : { fix: e.fix }) }
        : { message: e instanceof Error ? e.message : String(e) };
    attempt = { busy: false, error: { ...error, whileStatus: before } };
  }
  ui.setState((s) => ({ run: { ...s.run, [projectId]: attempt } }));
  void hq.refreshProjects();
};

/**
 * The status a toggle starts from: what the last accepted request asked for until the stream shows it
 * (two quick presses pause then resume, instead of pausing twice), else the stream's.
 */
export const effectiveStatus = (
  s: HqState,
  projectId: string,
  now: number = Date.now(),
): "active" | "paused" => {
  const expected = ui.getState().run[projectId]?.expected;
  // After a few seconds the stream is the truth again (another tab or Telegram may have changed it).
  return expected !== undefined && now < expected.until
    ? expected.status
    : runStatusOf(s, projectId).status;
};

/** Flips one project: paused → resume, running → pause. */
export const toggleRunning = (hq: Hq, projectId: string): Promise<void> =>
  setRunning(hq, projectId, effectiveStatus(hq.store.getState(), projectId) === "paused");

/** The last refusal, while the project is still in the status it was refused in (else it is stale). */
export const visibleRunError = (
  attempt: RunAttempt | undefined,
  status: "active" | "paused",
): RunAttempt["error"] => (attempt?.error?.whileStatus === status ? attempt.error : undefined);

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
