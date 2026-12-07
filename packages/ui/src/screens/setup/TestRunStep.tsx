import { useEffect, useState } from "react";
import type { SetupStateView, TaskStatus } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { ErrorNote } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Link, projectPath } from "../../app/router.js";
import { Button } from "../../components/Button.js";
import { Field } from "../../components/Field.js";
import { useHq } from "../../data/react.js";
import type { MessageKey } from "../../i18n/en.js";
import { StepFrame } from "./StepFrame.js";

/** How often the wizard looks at a test run in progress. */
const WATCH_MS = 3_000;

/** A task status in plain words. */
const STATUS_TEXT: Record<TaskStatus, MessageKey> = {
  todo: "setup.testrun.status.waiting",
  assigned: "setup.testrun.status.waiting",
  in_progress: "setup.testrun.status.working",
  blocked: "setup.testrun.status.blocked",
  checks: "setup.testrun.status.checks",
  gates: "setup.testrun.status.checks",
  ready_to_merge: "setup.testrun.status.review",
  done: "setup.testrun.status.done",
  reverted: "setup.testrun.status.cancelled",
  cancelled: "setup.testrun.status.cancelled",
};

/**
 * Optional, before the PRD (§1.17, OQ-32, ADR 0067): the lead adds one line the user chose to README.md
 * through a pull request, which the user merges from the Inbox with the passkey — the whole loop, proven.
 */
export const TestRunStep = ({
  state,
  onChanged,
  onNext,
}: {
  state: SetupStateView | undefined;
  onChanged: () => void;
  onNext: () => void;
}) => {
  const t = useT();
  const hq = useHq();
  const project = state?.project;
  const run = project?.testRun;
  const [line, setLine] = useState(() => t("setup.testrun.default"));
  const [error, setError] = useState<ErrorText>();
  const [busy, setBusy] = useState(false);
  const running = run !== undefined && run.status !== "done" && run.status !== "cancelled";

  // While it runs, the wizard follows it.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(onChanged, WATCH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [running, onChanged]);

  const cancel = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined || project === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.send(
        "POST",
        `/api/projects/${encodeURIComponent(project.id)}/setup/test-run/cancel`,
      );
      onChanged();
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  const start = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined || project === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.send("POST", `/api/projects/${encodeURIComponent(project.id)}/setup/test-run`, {
        line: line.trim(),
      });
      onChanged();
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepFrame
      titleKey="setup.step.testrun"
      leadKey="setup.testrun.lead"
      done={run?.status === "done"}
      onNext={onNext}
    >
      {project !== undefined && !project.runsAgents ? (
        <p className="max-w-prose text-sm" role="status">
          {t("setup.testrun.noAgents")}
        </p>
      ) : running ? (
        <div className="flex flex-col gap-2" data-testid="setup-testrun">
          <p className="text-sm" role="status">
            {t(STATUS_TEXT[run.status], { pr: run.prNumber ?? "" })}
          </p>
          {project?.blocked === undefined ? null : (
            // Why nothing moves (ADR 0070): the supervisor's last recovery error, in HQ's own words.
            <p
              className="max-w-prose text-sm text-accent"
              role="status"
              aria-live="polite"
              data-testid="setup-testrun-blocked"
            >
              {t("setup.testrun.blockedBy", { reason: project.blocked })}
            </p>
          )}
          {(run.status === "todo" || run.status === "assigned") && project !== undefined ? (
            <p className="max-w-prose text-xs text-text-muted">
              {t("setup.testrun.signInHint")}{" "}
              <Link
                href={projectPath(project.id, "team")}
                className="text-accent underline underline-offset-2"
              >
                {t("setup.testrun.openTeam")}
              </Link>
            </p>
          ) : null}
          {run.status === "ready_to_merge" && project !== undefined ? (
            <Link
              href={projectPath(project.id, "inbox")}
              className="w-fit text-sm text-accent underline underline-offset-2"
            >
              {t("setup.testrun.openInbox")}
            </Link>
          ) : null}
          <div>
            <Button variant="ghost" disabled={busy} onClick={() => void cancel()}>
              {t("setup.testrun.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {run?.status === "done" ? (
            <p className="text-sm" data-testid="setup-testrun">
              {t("setup.testrun.status.done", { pr: run.prNumber ?? "" })}
            </p>
          ) : null}
          <Field
            label={t("setup.testrun.line")}
            hint={t("setup.testrun.lineHint")}
            value={line}
            maxLength={200}
            onChange={(e) => {
              setLine(e.target.value);
            }}
          />
          <div>
            <Button
              variant={run?.status === "done" ? "secondary" : "primary"}
              disabled={busy || line.trim() === ""}
              onClick={() => void start()}
            >
              {t(run === undefined ? "setup.testrun.start" : "setup.testrun.again")}
            </Button>
          </div>
        </div>
      )}
      {error === undefined ? null : <ErrorNote error={error} alert />}
    </StepFrame>
  );
};
