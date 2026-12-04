import { useRef, useState } from "react";
import type { PullRequestRow } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../app/errors.js";
import { ErrorNote } from "../app/passkey.js";
import { useT } from "../app/prefs.js";
import { Link, projectPath } from "../app/router.js";
import { Button } from "../components/Button.js";
import { Dialog, DialogClose } from "../components/Dialog.js";
import { DataPanel } from "../components/Panel.js";
import { Segmented } from "../components/Segmented.js";
import { StatusBadge, type Status } from "../components/StatusGlyph.js";
import { useHq, useHqState } from "../data/react.js";
import type { ProjectState } from "../data/selectors.js";
import type { MessageKey } from "../i18n/en.js";
import { GateReports } from "./inbox/parts.js";
import {
  authorOf,
  canRevert,
  checkedNewest,
  openItemOf,
  prList,
  revertedTask,
  runsOf,
  type PrFilter,
} from "./prs/model.js";

const STATE: Record<PullRequestRow["state"], { status: Status; label: MessageKey }> = {
  open: { status: "working", label: "prs.state.open" },
  merged: { status: "passed", label: "prs.state.merged" },
  closed: { status: "stopped", label: "prs.state.closed" },
};

/** Revert a done task's merged PR (§1.12, ADR 0033), confirmed: a revert PR opens, the task waits. */
const Revert = ({
  projectId,
  pr,
  onOpened,
}: {
  projectId: string;
  pr: PullRequestRow;
  onOpened: (revertPr: number) => void;
}) => {
  const t = useT();
  const hq = useHq();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const cancel = useRef<HTMLButtonElement>(null);
  const taskId = pr.taskId;
  if (taskId === undefined) return null;
  const revert = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.send<{ revertPrNumber: number }>(
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/revert`,
      );
      setOpen(false);
      onOpened(result.revertPrNumber);
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div>
        <Button
          size="sm"
          onClick={() => {
            setError(undefined);
            setOpen(true);
          }}
        >
          {t("prs.revert")}
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        initialFocus={cancel}
        // The title without its "[M1-T01] " prefix (the id is already in the sentence).
        title={t("prs.revert.title", {
          task: taskId,
          title: pr.title.replace(/^\[[^\]]+\]\s*/u, ""),
        })}
        description={t("prs.revert.body")}
        body={error === undefined ? undefined : <ErrorNote error={error} alert />}
      >
        <DialogClose asChild>
          <Button ref={cancel}>{t("action.cancel")}</Button>
        </DialogClose>
        <Button variant="danger" disabled={busy} aria-busy={busy} onClick={() => void revert()}>
          {t("prs.revert.confirm")}
        </Button>
      </Dialog>
    </>
  );
};

/** One PR: a header that opens its details (gate runs by round, findings, its open item, revert). */
const PrItem = ({
  projectId,
  pr,
  state,
  expanded,
  onToggle,
}: {
  projectId: string;
  pr: PullRequestRow;
  state: ProjectState;
  expanded: boolean;
  onToggle: () => void;
}) => {
  const t = useT();
  const shown = STATE[pr.state];
  const item = openItemOf(state, pr.number);
  const reverts = revertedTask(state, pr);
  const author = authorOf(state, pr);
  const header = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState<number>();
  return (
    <li className="border-b border-border last:border-b-0" data-testid="pr">
      <h3 className="text-base">
        <button
          ref={header}
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-3 text-left font-ui text-sm hover:bg-raised"
        >
          <span className="num text-text-muted">#{pr.number}</span>
          <span className="min-w-0 flex-1 font-medium break-words" lang="en">
            {pr.title}
          </span>
          {reverts === undefined ? null : (
            <span className="text-xs text-accent">{t("prs.reverts", { task: reverts })}</span>
          )}
          {author === undefined ? null : <span className="text-xs text-text-muted">{author}</span>}
          <StatusBadge status={shown.status} label={t(shown.label)} />
        </button>
      </h3>
      {expanded ? (
        <div className="flex flex-col gap-3 pb-4 pl-4 text-sm" data-testid="pr-details">
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
            {pr.taskId === undefined ? null : (
              <span>
                {t("inbox.task")} <span className="num text-text">{pr.taskId}</span>
              </span>
            )}
            <span className="num">{pr.branch}</span>
            <span>
              {t("inbox.head")} <span className="num text-text">{pr.headSha.slice(0, 8)}</span>
            </span>
            {pr.state === "open" ? (
              <span className={checkedNewest(pr) ? "text-ok" : "text-accent"}>
                {t(
                  checkedNewest(pr)
                    ? "prs.checkedNewest"
                    : pr.checkedSha === undefined
                      ? "prs.neverChecked"
                      : "prs.notChecked",
                )}
              </span>
            ) : null}
          </p>
          <GateReports runs={runsOf(state, pr.number)} />
          {item === undefined ? null : (
            <p>
              <Link href={projectPath(projectId, "inbox")} className="underline underline-offset-4">
                {t(item.kind === "escalation" ? "prs.toEscalation" : "prs.toMerge")}
              </Link>
            </p>
          )}
          {canRevert(state, pr) ? (
            <Revert
              projectId={projectId}
              pr={pr}
              onOpened={(n) => {
                setOpened(n);
                // The button goes once the stream says the task was reverted: keep focus on the PR.
                header.current?.focus();
              }}
            />
          ) : null}
          <p role="status" className="text-sm">
            {opened === undefined ? null : (
              <>
                {t("prs.revert.opened", { n: opened })}{" "}
                <Link
                  href={projectPath(projectId, "inbox")}
                  className="underline underline-offset-4"
                >
                  {t("prs.toMerge")}
                </Link>
              </>
            )}
          </p>
        </div>
      ) : null}
    </li>
  );
};

/** PRs and gates (§1.12, §1.15): every PR, its checks and gate rounds, and reverting a done task. */
export const Prs = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const state = useHqState((s) => s.connections[projectId]?.state);
  const [filter, setFilter] = useState<PrFilter>("all");
  const [open, setOpen] = useState<number>();
  if (state === undefined) {
    return <p className="text-sm text-text-muted">{t("app.loadingProject")}</p>;
  }
  const prs = prList(state, filter);
  return (
    <div className="flex flex-col gap-4">
      <Segmented<PrFilter>
        label={t("inbox.show")}
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: t("inbox.filter.all") },
          { value: "open", label: t("prs.state.open") },
          { value: "merged", label: t("prs.state.merged") },
          { value: "closed", label: t("prs.state.closed") },
        ]}
      />
      <DataPanel>
        {prs.length === 0 ? (
          <p className="text-sm text-text-muted">
            {t(Object.keys(state.pullRequests).length === 0 ? "prs.none" : "prs.noneMatch")}
          </p>
        ) : (
          <ul data-testid="prs">
            {prs.map((pr) => (
              <PrItem
                key={pr.number}
                projectId={projectId}
                pr={pr}
                state={state}
                expanded={open === pr.number}
                onToggle={() => {
                  setOpen(open === pr.number ? undefined : pr.number);
                }}
              />
            ))}
          </ul>
        )}
      </DataPanel>
    </div>
  );
};
