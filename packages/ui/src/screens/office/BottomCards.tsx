import { useEffect, useRef, useState } from "react";
import type { ActionRow, ClientEvent, TaskRow, TaskStatus } from "@kdsah-hq/shared";
import { openAgent } from "../../app/controls.js";
import { useT } from "../../app/prefs.js";
import { Link, projectPath } from "../../app/router.js";
import { DataPanel } from "../../components/Panel.js";
import { useHq, useHqState } from "../../data/react.js";
import type { ProjectState } from "../../data/selectors.js";
import { en, type MessageKey } from "../../i18n/en.js";
import { QuestionCard } from "../inbox/SimpleCards.js";
import { describeEvent } from "../timeline/model.js";

/**
 * The cards under the office (the redesign, R6): the newest question waiting on the user, answered
 * right here (the same card and rules as the Inbox); what just happened; and the work in progress.
 */

const KEYS = new Set(Object.keys(en));

/** Events that say what the team did; the chatter (each tool call, usage, a blocked host) stays out. */
const QUIET = new Set(["tool.used", "usage.recorded", "network.blocked", "credential.issued"]);

/** Work under way, in flow order (the Plan's columns). */
const ACTIVE: readonly TaskStatus[] = [
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
  "assigned",
  "blocked",
];

/** The newest open question for the user, if any. */
export const newestQuestion = (state: ProjectState): ActionRow | undefined => {
  let newest: ActionRow | undefined;
  for (const a of Object.values(state.actions)) {
    if (a.kind !== "question" || a.status !== "open") continue;
    if (newest === undefined || a.createdAt > newest.createdAt) newest = a;
  }
  return newest;
};

/** The tasks under way, furthest along first, then by id. */
export const activeTasks = (state: ProjectState): TaskRow[] =>
  Object.values(state.tasks)
    .filter((t) => ACTIVE.includes(t.status))
    .sort(
      (a, b) =>
        ACTIVE.indexOf(a.status) - ACTIVE.indexOf(b.status) ||
        a.id.localeCompare(b.id, undefined, { numeric: true }),
    );

/** The last few events worth showing, newest first. */
export const recentOf = (events: readonly ClientEvent[], n = 5): ClientEvent[] =>
  events.filter((e) => !QUIET.has(e.type)).slice(0, n);

/** The newest events, read again at most every two seconds while the stream moves. */
const useRecentEvents = (projectId: string): ClientEvent[] => {
  const hq = useHq();
  const lastEventId = useHqState((s) => s.connections[projectId]?.lastEventId ?? 0);
  const [events, setEvents] = useState<ClientEvent[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const first = useRef(true);
  useEffect(() => {
    if (timer.current !== undefined) return;
    timer.current = setTimeout(
      () => {
        timer.current = undefined;
        first.current = false;
        const api = hq.api();
        if (api === undefined) return;
        api.events(projectId, undefined, 30).then(
          (page) => {
            setEvents(page.events);
          },
          () => undefined,
        );
      },
      first.current ? 0 : 2000,
    );
  }, [hq, projectId, lastEventId]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return events;
};

const Question = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const t = useT();
  const q = newestQuestion(state);
  if (q === undefined) return <p className="text-sm text-text-muted">{t("cards.question.none")}</p>;
  const asker = q.agentId === undefined ? undefined : state.agents[q.agentId];
  return (
    <div className="flex flex-col gap-2" data-testid="card-question">
      {asker === undefined ? null : (
        <button
          type="button"
          className="self-start text-sm font-medium hover:underline"
          onClick={() => {
            openAgent(projectId, asker.id);
          }}
        >
          {asker.name}
        </button>
      )}
      <QuestionCard projectId={projectId} action={q} state={state} />
    </div>
  );
};

const Recent = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const recent = recentOf(useRecentEvents(projectId));
  return (
    <div className="flex flex-col gap-2">
      {recent.length === 0 ? (
        <p className="text-sm text-text-muted">{t("cards.recent.none")}</p>
      ) : (
        <ul className="flex flex-col gap-1.5 text-sm" data-testid="card-recent">
          {recent.map((e) => {
            const { key, vars } = describeEvent(e, KEYS);
            return (
              <li key={e.id} className="truncate">
                {t(key, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])))}
              </li>
            );
          })}
        </ul>
      )}
      <Link href={projectPath(projectId, "timeline")} className="text-xs text-text-muted underline">
        {t("cards.recent.all")}
      </Link>
    </div>
  );
};

const Tasks = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const t = useT();
  const tasks = activeTasks(state).slice(0, 5);
  return (
    <div className="flex flex-col gap-2">
      {tasks.length === 0 ? (
        <p className="text-sm text-text-muted">{t("cards.tasks.none")}</p>
      ) : (
        <ul className="flex flex-col gap-1.5 text-sm" data-testid="card-tasks">
          {tasks.map((task) => {
            const who = task.assignee === undefined ? undefined : state.agents[task.assignee];
            return (
              <li key={task.id} className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  className="min-w-0 truncate text-left hover:underline"
                  disabled={who === undefined}
                  onClick={() => {
                    if (who !== undefined) openAgent(projectId, who.id);
                  }}
                >
                  <span className="num text-text-muted">{task.id}</span> {task.title}
                </button>
                <span className="shrink-0 text-xs text-text-muted">
                  {who === undefined ? "" : `${who.name} · `}
                  {t(`plan.col.${task.status}` as MessageKey)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <Link href={projectPath(projectId, "plan")} className="text-xs text-text-muted underline">
        {t("cards.tasks.all")}
      </Link>
    </div>
  );
};

export const BottomCards = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const t = useT();
  return (
    <section
      aria-label={t("cards.label")}
      className="grid gap-4 lg:grid-cols-3"
      data-testid="bottom-cards"
    >
      <DataPanel title={t("cards.question")}>
        <Question projectId={projectId} state={state} />
      </DataPanel>
      <DataPanel title={t("cards.recent")}>
        <Recent projectId={projectId} />
      </DataPanel>
      <DataPanel title={t("cards.tasks")}>
        <Tasks projectId={projectId} state={state} />
      </DataPanel>
    </section>
  );
};
