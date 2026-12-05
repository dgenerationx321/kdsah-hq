import type { Projection, StoredEvent, TaskStatus } from "@kdsah-hq/shared";
import { canMoveTask, illegal, without } from "./machines.js";

export type { TaskRow, TasksState } from "@kdsah-hq/shared";
import type { TaskRow, TasksState } from "@kdsah-hq/shared";

const existing = (state: TasksState, id: string): TaskRow => {
  const row = state[id];
  if (row === undefined) throw illegal(`Task ${id} does not exist`);
  return row;
};

const put = (state: TasksState, row: TaskRow): TasksState => ({ ...state, [row.id]: row });

const moveStatus = (row: TaskRow, to: TaskStatus, at: string): TaskRow => {
  const from = row.status;
  if (to === "blocked") return { ...row, status: to, blockedFrom: from, updatedAt: at };
  const base = without(row, "blockedFrom");
  if (to === "todo" && from === "reverted") {
    // A reverted task starts a fresh attempt: new assignee, branch, PR and round count.
    return {
      ...without(base, "assignee", "branch", "prNumber"),
      status: to,
      rounds: 0,
      updatedAt: at,
    };
  }
  if (to === "todo") {
    // Agent lost (§2.1), also while blocked: back to todo, branch kept, assignee cleared.
    return { ...without(base, "assignee"), status: to, updatedAt: at };
  }
  return { ...base, status: to, updatedAt: at };
};

/** Tasks and their §2.1 state machine. Every illegal move throws `ILLEGAL_TRANSITION`. */
export const tasksProjection: Projection<TasksState> = {
  name: "tasks",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "task.created": {
        if (state[e.taskId] !== undefined) throw illegal(`Task ${e.taskId} already exists`);
        // The lead never writes code; its one task is the setup test run (OQ-32, ADR 0067).
        if (e.role === "lead" && e.origin !== "setup-test-run") {
          throw illegal(`Task ${e.taskId} is for the lead, which takes no plan tasks`);
        }
        return put(state, {
          id: e.taskId,
          milestoneId: e.milestoneId,
          title: e.title,
          body: e.body,
          role: e.role,
          files: e.files,
          needs: e.needs,
          shared: e.shared,
          size: e.size,
          acceptance: e.acceptance,
          ...(e.implements === undefined || e.implements.length === 0
            ? {}
            : { implements: e.implements }),
          ...(e.sizeReason === undefined ? {} : { sizeReason: e.sizeReason }),
          ...(e.origin === undefined ? {} : { origin: e.origin }),
          status: "todo",
          rounds: 0,
          createdAt: e.at,
          updatedAt: e.at,
        });
      }
      case "task.revised": {
        const row = existing(state, e.taskId);
        if (row.origin !== undefined) throw illegal(`Task ${e.taskId} is the setup test run`);
        if (row.status !== "todo") {
          throw illegal(`Task ${e.taskId} is ${row.status}; only a todo task can be revised`);
        }
        const changes = Object.fromEntries(
          Object.entries(e.changes).filter(([, value]) => value !== undefined),
        ) as Partial<TaskRow>;
        // An approved change to a held reverted task ends its hold (ADR 0042, OQ-26).
        return put(state, { ...without(row, "revertPr"), ...changes, updatedAt: e.at });
      }
      case "task.assigned": {
        const row = existing(state, e.taskId);
        if (row.status !== "todo") {
          throw illegal(`Task ${e.taskId} is ${row.status}; only a todo task can be assigned`);
        }
        return put(state, {
          ...without(row, "revertPr"),
          status: "assigned",
          assignee: e.agentId,
          branch: e.branch,
          updatedAt: e.at,
        });
      }
      case "task.status": {
        const row = existing(state, e.taskId);
        if (row.status !== e.from) {
          throw illegal(
            `Task ${e.taskId} is ${row.status}, not ${e.from}; the status change is out of date`,
          );
        }
        if (!canMoveTask(row.status, e.to, row.blockedFrom)) {
          throw illegal(`Task ${e.taskId} is ${row.status}; it cannot move to ${e.to}`);
        }
        return put(state, moveStatus(row, e.to, e.at));
      }
      case "task.reverted": {
        const row = existing(state, e.taskId);
        if (row.status !== "done") {
          throw illegal(`Task ${e.taskId} is ${row.status}; only a done task can be reverted`);
        }
        return put(state, {
          ...row,
          status: "reverted",
          revertPr: e.revertPrNumber,
          updatedAt: e.at,
        });
      }
      case "pr.merged": {
        // A merged revert ends its task's hold (ADR 0042).
        const held = Object.values(state).find((t) => t.revertPr === e.prNumber);
        return held === undefined
          ? state
          : put(state, { ...without(held, "revertPr"), updatedAt: e.at });
      }
      case "pr.opened": {
        if (e.taskId === undefined) return state;
        const row = state[e.taskId];
        if (row === undefined || row.prNumber === e.prNumber) return state;
        return put(state, { ...row, prNumber: e.prNumber, updatedAt: e.at });
      }
      case "gate.failed": {
        // A round fails once however many gates fail in it; failed checks are gate "checks"
        // (P0-02 D1), so both count (§2.5 "rounds += 1").
        const row = Object.values(state).find((t) => t.prNumber === e.prNumber);
        if (row === undefined || e.round <= row.rounds) return state;
        return put(state, { ...row, rounds: e.round, updatedAt: e.at });
      }
      default:
        return state;
    }
  },
};
