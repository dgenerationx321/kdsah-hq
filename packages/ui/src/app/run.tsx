import { useShallow } from "zustand/react/shallow";
import { Button } from "../components/Button.js";
import { StatusBadge, type Status } from "../components/StatusGlyph.js";
import { useHq, useHqState } from "../data/react.js";
import type { MessageKey } from "../i18n/en.js";
import {
  anyRunning,
  runStatusOf,
  toggleAll,
  toggleRunning,
  useUi,
  visibleRunError,
  type RunStatus,
} from "./controls.js";
import { usePrefs, useT } from "./prefs.js";

export type { RunStatus } from "./controls.js";

/** Whether a project runs (ADR 0049): live from its stream once open, else from the project list. */
export const useRunStatus = (projectId: string): RunStatus =>
  useHqState(useShallow((s) => runStatusOf(s, projectId)));

const RUN: Record<
  "active" | "user" | "emergency" | "budget",
  { status: Status; label: MessageKey }
> = {
  active: { status: "working", label: "project.active" },
  user: { status: "paused", label: "project.paused.user" },
  emergency: { status: "stopped", label: "project.paused.emergency" },
  budget: { status: "paused", label: "project.paused.budget" },
};

/** The project's run state as a badge: running, or paused with why (shape and words, not colour alone). */
export const RunBadge = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const run = useRunStatus(projectId);
  const shown = RUN[run.status === "active" ? "active" : (run.reason ?? "user")];
  return <StatusBadge status={shown.status} label={t(shown.label)} />;
};

/** Why the last pause / resume was refused, beside its button. */
const RunError = ({ projectId }: { projectId: string }) => {
  const status = useRunStatus(projectId).status;
  // A refusal goes stale once the status changes (resumed from another tab, Telegram or the CLI).
  const error = useUi((s) => visibleRunError(s.run[projectId], status));
  if (error === undefined) return null;
  return (
    <span role="alert" className="max-w-xs text-right text-xs text-danger">
      {error.message}
      {error.fix === undefined ? null : <span className="block text-text-muted">{error.fix}</span>}
    </span>
  );
};

/**
 * Pause or resume a project (§2.3). The HUD's button is the visible twin of `Space` (§1.15, ADR 0050)
 * and says "Pause all" / "Resume all"; a Lobby row's says "Pause" / "Resume" and names the project.
 */
export const RunToggle = ({
  projectId,
  size = "md",
  all = false,
  name,
}: {
  projectId: string;
  size?: "sm" | "md";
  all?: boolean;
  /** The project's name, so each row's button says which project it acts on (Lobby). */
  name?: string;
}) => {
  const { t, shortcuts } = usePrefs();
  const hq = useHq();
  const run = useRunStatus(projectId);
  const busy = useUi((s) => s.run[projectId]?.busy === true);
  const paused = run.status === "paused";
  const label = paused
    ? t(all ? "action.resume" : "action.resumeProject")
    : t(all ? "action.pause" : "action.pauseProject");
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button
        size={size}
        variant="secondary"
        disabled={busy}
        aria-busy={busy}
        {...(all && shortcuts ? { shortcut: "Space", shortcutLabel: t("key.space") } : {})}
        aria-label={
          name === undefined
            ? undefined
            : t(paused ? "lobby.resumeNamed" : "lobby.pauseNamed", { name })
        }
        onClick={() => void toggleRunning(hq, projectId)}
      >
        {label}
      </Button>
      <RunError projectId={projectId} />
    </span>
  );
};

/** The Lobby's pause / resume all (`Space` there): every running project, or every paused one. */
export const RunAllToggle = () => {
  const { t, shortcuts } = usePrefs();
  const hq = useHq();
  const running = useHqState(anyRunning);
  const busy = useUi((s) => Object.values(s.run).some((r) => r.busy));
  return (
    <Button
      variant="secondary"
      disabled={busy}
      aria-busy={busy}
      {...(shortcuts ? { shortcut: "Space", shortcutLabel: t("key.space") } : {})}
      onClick={() => void toggleAll(hq)}
    >
      {t(running ? "action.pause" : "action.resume")}
    </Button>
  );
};
