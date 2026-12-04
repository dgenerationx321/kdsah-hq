import {
  createProjectionView,
  UI_PROJECTIONS,
  type UiProjections,
  type ViewState,
} from "@kdsah-hq/core";
import type { ClientEvent, EventsPage, StoredEvent } from "@kdsah-hq/shared";

/**
 * Replay (§1.15, ADR 0054): the project as it was right after one event — every event up to it, read in
 * pages from the daemon and applied in order to core's projections in the browser (ADR 0048). Read-only:
 * nothing goes back to the daemon.
 */

/** Reads one page of events, newest first, before an id (the API's `GET /events`). */
export type PageReader = (before: number | undefined, limit: number) => Promise<EventsPage>;

const PAGE = 500;

/** Every event with an id up to `upTo`, oldest first. */
export const eventsUpTo = async (read: PageReader, upTo: number): Promise<ClientEvent[]> => {
  const out: ClientEvent[] = [];
  let before: number | undefined = upTo + 1;
  while (before !== undefined) {
    const page = await read(before, PAGE);
    out.push(...page.events.filter((e) => e.id <= upTo));
    before = page.nextBefore ?? undefined;
  }
  return out.sort((a, b) => a.id - b.id);
};

/** The projections after applying `events` (oldest first) from an empty project. */
export const rebuild = (events: readonly ClientEvent[]): ViewState<UiProjections> => {
  const view = createProjectionView(UI_PROJECTIONS, { lastEventId: 0, state: {} });
  // Client events lack only the token hash, which no projection the page shows needs.
  const result = view.apply(events as unknown as StoredEvent[]);
  if ("diverged" in result) {
    throw new Error(`The log could not be replayed (${result.diverged.kind})`);
  }
  return view.all();
};

/** What the replay shows of a moment: tasks by state, the team, PRs, milestones, open Inbox items. */
export interface Moment {
  tasks: Record<string, number>;
  agents: number;
  prs: { open: number; merged: number };
  milestones: { done: number; total: number };
  needsYou: number;
}

export const momentOf = (state: ViewState<UiProjections>): Moment => {
  const tasks: Record<string, number> = {};
  for (const t of Object.values(state.tasks)) tasks[t.status] = (tasks[t.status] ?? 0) + 1;
  const prs = Object.values(state.pullRequests);
  const milestones = Object.values(state.milestones);
  return {
    tasks,
    agents: Object.values(state.agents).filter((a) => a.status !== "stopped").length,
    prs: {
      open: prs.filter((p) => p.state === "open").length,
      merged: prs.filter((p) => p.state === "merged").length,
    },
    milestones: {
      done: milestones.filter((m) => m.status === "completed").length,
      total: milestones.length,
    },
    needsYou: Object.values(state.actions).filter((a) => a.status === "open").length,
  };
};
