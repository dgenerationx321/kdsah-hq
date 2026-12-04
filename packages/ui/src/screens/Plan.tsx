import { lazy, Suspense, useMemo, useState } from "react";
import type { WaitReason } from "@kdsah-hq/core";
import type { TaskRow, TaskStatus } from "@kdsah-hq/shared";
import { useT } from "../app/prefs.js";
import { ChunkBoundary } from "../components/ChunkBoundary.js";
import { DataPanel } from "../components/Panel.js";
import { ChunkFailed } from "../shell/ChunkFailed.js";
import { Segmented } from "../components/Segmented.js";
import { useHqState } from "../data/react.js";
import type { ProjectState } from "../data/selectors.js";
import type { MessageKey } from "../i18n/en.js";
import { boardColumns, reasonsOf } from "./plan/model.js";

/** The graph is a separate chunk (React Flow): the first load never carries it. */
const PlanGraph = lazy(() =>
  import("./plan/PlanGraph.js").then((module) => ({ default: module.PlanGraph })),
);

type View = "board" | "graph";
const VIEW_KEY = "hq.planView";

const readView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === "graph" ? "graph" : "board";
  } catch {
    return "board";
  }
};

const COLUMN: Record<TaskStatus, MessageKey> = {
  todo: "plan.col.todo",
  assigned: "plan.col.assigned",
  in_progress: "plan.col.in_progress",
  checks: "plan.col.checks",
  gates: "plan.col.gates",
  ready_to_merge: "plan.col.ready_to_merge",
  done: "plan.col.done",
  blocked: "plan.col.blocked",
  cancelled: "plan.col.cancelled",
  reverted: "plan.col.reverted",
};

/** Why a waiting task waits, in words. */
export const useReasonText = (): ((reason: WaitReason) => string) => {
  const t = useT();
  return (reason) => {
    switch (reason.kind) {
      case "held":
        return t("plan.why.held");
      case "revert":
        return t("plan.why.revert", { pr: reason.prNumber });
      case "milestone":
        return t("plan.why.milestone", { id: reason.milestoneId });
      case "needs":
        return t("plan.why.needs", { tasks: reason.tasks.join(", ") });
      case "locked":
        return t("plan.why.locked", { tasks: reason.by.join(", ") });
      case "ready":
        return t("plan.why.ready");
    }
  };
};

/** One task on the board: what it is, who has it, and why it waits when it does. */
const TaskCard = ({
  task,
  state,
  reason,
}: {
  task: TaskRow;
  state: ProjectState;
  reason: WaitReason | undefined;
}) => {
  const t = useT();
  const why = useReasonText();
  const assignee =
    task.assignee === undefined ? undefined : (state.agents[task.assignee]?.name ?? task.assignee);
  const change = state.planChanges[task.id];
  return (
    <li
      className="flex flex-col gap-1 rounded-sm border border-border bg-surface p-2.5 text-sm"
      data-testid="task-card"
    >
      <span className="flex items-baseline gap-2">
        <span className="num text-xs text-text-muted">{task.id}</span>
        <span className="text-xs text-text-muted">
          {task.role} · {task.size}
        </span>
      </span>
      <span className="font-medium break-words" lang="en">
        {task.title}
      </span>
      {assignee === undefined && task.prNumber === undefined ? null : (
        <span className="flex flex-wrap gap-x-3 text-xs text-text-muted">
          {assignee === undefined ? null : <span>{assignee}</span>}
          {task.prNumber === undefined ? null : (
            <span className="num">{t("plan.pr", { n: task.prNumber })}</span>
          )}
        </span>
      )}
      {change === undefined ? null : (
        <span className="text-xs text-accent">
          {t(change.cancel === true ? "plan.change.cancel" : "plan.change.pending")}
        </span>
      )}
      {reason === undefined ? null : (
        <span
          className={`text-xs ${reason.kind === "ready" ? "text-ok" : "text-text-muted"}`}
          data-testid="task-why"
        >
          {why(reason)}
        </span>
      )}
    </li>
  );
};

/** Tasks by state (§2.1): one column per state, in plan order. */
const Board = ({ state }: { state: ProjectState }) => {
  const t = useT();
  // Only the tasks, milestones and pending changes decide the reasons (each check compiles globs).
  const reasons = useMemo(
    () => reasonsOf(state),
    [state.tasks, state.milestones, state.planChanges],
  );
  const columns = boardColumns(state);
  return (
    <div className="flex gap-3 overflow-x-auto pb-2" data-testid="board">
      {columns.map((column) => (
        <section
          key={column.status}
          aria-labelledby={`col-${column.status}`}
          className="flex w-60 shrink-0 flex-col gap-2 rounded-md border border-panel-edge bg-panel-bg p-2.5"
        >
          <h3
            id={`col-${column.status}`}
            className="flex items-baseline justify-between gap-2 text-sm"
          >
            <span>{t(COLUMN[column.status])}</span>
            <span className="num font-ui text-xs text-text-muted">{column.tasks.length}</span>
          </h3>
          {column.tasks.length === 0 ? (
            <p className="text-xs text-text-muted">{t("plan.col.empty")}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {column.tasks.map((task) => (
                <TaskCard key={task.id} task={task} state={state} reason={reasons[task.id]} />
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
};

/** The lead's draft plan (ADR 0025): shown apart, never scheduled until the team and plan are approved. */
const Draft = ({ state }: { state: ProjectState }) => {
  const t = useT();
  const milestones = Object.values(state.draftMilestones).sort((a, b) => a.position - b.position);
  if (milestones.length === 0 && Object.keys(state.draftTasks).length === 0) return null;
  return (
    <section
      className="flex flex-col gap-3 rounded-md border-2 border-dashed border-border-input p-4"
      data-testid="draft"
    >
      <h3 className="text-sm">{t("plan.draft.title")}</h3>
      <p className="text-xs text-text-muted">{t("plan.draft.body")}</p>
      <ol className="flex flex-col gap-3">
        {milestones.map((m) => (
          <li key={m.id} className="flex flex-col gap-1">
            <span className="text-sm">
              <span className="num text-text-muted">{m.id}</span>{" "}
              <span className="font-medium" lang="en">
                {m.title}
              </span>
            </span>
            <ul className="flex flex-col gap-0.5 pl-4 text-xs">
              {Object.values(state.draftTasks)
                .filter((task) => task.milestoneId === m.id)
                .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
                .map((task) => (
                  <li key={task.id} className="flex flex-wrap gap-2">
                    <span className="num text-text-muted">{task.id}</span>
                    <span lang="en">{task.title}</span>
                    <span className="text-text-muted">
                      {task.role} · {task.size}
                      {task.needs.length === 0
                        ? ""
                        : ` · ${t("plan.needsShort", { tasks: task.needs.join(", ") })}`}
                    </span>
                  </li>
                ))}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
};

/** The Plan (§1.15): a board by task state and a dependency graph, the draft shown apart. */
export const Plan = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const state = useHqState((s) => s.connections[projectId]?.state);
  const [view, setView] = useState<View>(readView);
  const choose = (next: View): void => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // A blocked storage only forgets the choice.
    }
  };
  if (state === undefined) {
    return <p className="text-sm text-text-muted">{t("app.loadingProject")}</p>;
  }
  const empty = Object.keys(state.tasks).length === 0;
  return (
    <div className="flex flex-col gap-4">
      <Segmented<View>
        label={t("plan.view")}
        value={view}
        onChange={choose}
        options={[
          { value: "board", label: t("plan.view.board") },
          { value: "graph", label: t("plan.view.graph") },
        ]}
      />
      {empty ? (
        <DataPanel>
          <p className="text-sm text-text-muted">{t("plan.empty")}</p>
        </DataPanel>
      ) : view === "board" ? (
        <Board state={state} />
      ) : (
        <ChunkBoundary fallback={(reload) => <ChunkFailed reload={reload} />}>
          <Suspense fallback={<p className="text-sm text-text-muted">{t("app.loadingScreen")}</p>}>
            <PlanGraph state={state} />
          </Suspense>
        </ChunkBoundary>
      )}
      <Draft state={state} />
    </div>
  );
};
