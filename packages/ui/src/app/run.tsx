import { useState } from "react";
import type { ProjectStatusRow } from "@kdsah-hq/shared";
import { Button } from "../components/Button.js";
import { StatusBadge, type Status } from "../components/StatusGlyph.js";
import { ApiError } from "../data/api.js";
import { useHq, useHqState } from "../data/react.js";
import type { MessageKey } from "../i18n/en.js";
import { useT } from "./prefs.js";

/** Whether a project runs (ADR 0049): live from its stream once open, else from the project list. */
export type RunStatus = Pick<ProjectStatusRow, "status" | "reason">;

export const useRunStatus = (projectId: string): RunStatus => {
  const live = useHqState((s) => s.connections[projectId]?.state?.projectStatus.current);
  const listed = useHqState((s) => s.projects.find((p) => p.id === projectId)?.status);
  const hasState = useHqState((s) => s.connections[projectId]?.state !== undefined);
  if (hasState) {
    return live === undefined
      ? { status: "active" }
      : { status: live.status, ...(live.reason === undefined ? {} : { reason: live.reason }) };
  }
  return { status: listed === "paused" ? "paused" : "active" };
};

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

/**
 * Pause or resume a project (§2.3). The page changes when the daemon's event arrives over the stream; a
 * refused resume (a spent budget, ADR 0032) shows the daemon's reason and fix beside the button.
 */
export const RunToggle = ({
  projectId,
  size = "md",
  all = false,
  name,
}: {
  projectId: string;
  /** The project's name, so each row's button says which project it acts on (Lobby). */
  name?: string;
  size?: "sm" | "md";
  /** The HUD's wording: "Pause all" / "Resume all" (§1.15) rather than the Lobby's "Pause" / "Resume". */
  all?: boolean;
}) => {
  const t = useT();
  const hq = useHq();
  const run = useRunStatus(projectId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; fix?: string }>();
  const paused = run.status === "paused";
  const toggle = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.send(
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/${paused ? "resume" : "pause"}`,
      );
      void hq.refreshProjects();
    } catch (e) {
      setError(
        e instanceof ApiError
          ? { message: e.message, ...(e.fix === undefined ? {} : { fix: e.fix }) }
          : { message: e instanceof Error ? e.message : String(e) },
      );
    } finally {
      setBusy(false);
    }
  };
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
        aria-label={
          name === undefined
            ? undefined
            : t(paused ? "lobby.resumeNamed" : "lobby.pauseNamed", { name })
        }
        onClick={() => void toggle()}
      >
        {label}
      </Button>
      {error === undefined ? null : (
        <span role="alert" className="max-w-xs text-right text-xs text-danger">
          {error.message}
          {error.fix === undefined ? null : (
            <span className="block text-text-muted">{error.fix}</span>
          )}
        </span>
      )}
    </span>
  );
};
