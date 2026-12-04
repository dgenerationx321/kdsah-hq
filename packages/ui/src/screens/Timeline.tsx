import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClientEvent, EventsPage } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../app/errors.js";
import { useFormat } from "../app/format.js";
import { ErrorNote } from "../app/passkey.js";
import { useT } from "../app/prefs.js";
import { Button } from "../components/Button.js";
import { DataPanel } from "../components/Panel.js";
import { Switch } from "../components/Switch.js";
import { useHq, useHqState } from "../data/react.js";
import type { PasskeySummary } from "../data/passkey.js";
import { en, type MessageKey } from "../i18n/en.js";
import { STATUS_LABEL } from "../shell/agent-status.js";
import {
  describeEvent,
  KINDS,
  matches,
  mergeEvents,
  type Kind,
  type TimelineFilter,
} from "./timeline/model.js";
import { eventsUpTo, momentOf, rebuild, type Moment } from "./timeline/replay.js";

const KEYS = new Set(Object.keys(en));
const PAGE = 200;
const ROW = 52;

const KIND_LABEL: Record<Kind, MessageKey> = {
  tasks: "timeline.kind.tasks",
  prs: "timeline.kind.prs",
  team: "timeline.kind.team",
  approvals: "timeline.kind.approvals",
  access: "timeline.kind.access",
  messages: "timeline.kind.messages",
  cost: "timeline.kind.cost",
  system: "timeline.kind.system",
};

/** The project's events, newest first: pages read as the list scrolls, the newest kept current. */
const useEvents = (projectId: string) => {
  const hq = useHq();
  const t = useT();
  const [events, setEvents] = useState<ClientEvent[]>([]);
  const [next, setNext] = useState<number | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const lastEventId = useHqState((s) => s.connections[projectId]?.lastEventId ?? 0);
  const loading = useRef(false);

  const read = useCallback(
    async (before: number | undefined): Promise<EventsPage | undefined> => {
      const api = hq.api();
      if (api === undefined) return undefined;
      try {
        return await api.events(projectId, before, PAGE);
      } catch (e) {
        setError(errorText(t, e));
        return undefined;
      }
    },
    [hq, projectId, t],
  );

  // The newest page, first and whenever new events arrive (at most once a second).
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () => {
        void read(undefined).then((page) => {
          if (!live || page === undefined) return;
          setEvents((old) => mergeEvents(page.events, old));
          setNext((n) => (n === undefined ? page.nextBefore : n));
        });
      },
      events.length === 0 ? 0 : 1000,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `events.length` only picks the delay.
  }, [read, lastEventId]);

  const more = useCallback(async (): Promise<void> => {
    if (loading.current || next === null || next === undefined) return;
    loading.current = true;
    setBusy(true);
    const page = await read(next);
    if (page !== undefined) {
      setEvents((old) => mergeEvents([], [...old, ...page.events]));
      setNext(page.nextBefore);
    }
    loading.current = false;
    setBusy(false);
  }, [next, read]);

  return { events, more, hasMore: next !== null, busy, error };
};

/** The project right after one event, rebuilt in the browser; a slider steps through the events. */
const Replay = ({
  projectId,
  upTo,
  onClose,
}: {
  projectId: string;
  upTo: number;
  onClose: () => void;
}) => {
  const t = useT();
  const hq = useHq();
  const [events, setEvents] = useState<ClientEvent[]>();
  const [at, setAt] = useState(upTo);
  const [error, setError] = useState<ErrorText>();
  useEffect(() => {
    const api = hq.api();
    if (api === undefined) return;
    let live = true;
    setEvents(undefined);
    setAt(upTo);
    eventsUpTo((before, limit) => api.events(projectId, before, limit), upTo).then(
      (list) => {
        if (live) setEvents(list);
      },
      (e: unknown) => {
        if (live) setError(errorText(t, e));
      },
    );
    return () => {
      live = false;
    };
  }, [hq, projectId, upTo, t]);
  const moment: Moment | undefined = useMemo(() => {
    if (events === undefined) return undefined;
    try {
      return momentOf(rebuild(events.filter((e) => e.id <= at)));
    } catch (e) {
      setError(errorText(t, e));
      return undefined;
    }
  }, [events, at, t]);
  return (
    <DataPanel title={t("timeline.replay.title", { id: at })}>
      <div className="flex flex-col gap-3" data-testid="replay">
        <p className="text-xs text-text-muted">{t("timeline.replay.body")}</p>
        {error !== undefined ? <ErrorNote error={error} /> : null}
        {events === undefined ? (
          <p className="text-sm text-text-muted">{t("app.loadingScreen")}</p>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span>{t("timeline.replay.step", { id: at, total: upTo })}</span>
              <input
                type="range"
                min={1}
                max={upTo}
                value={at}
                className="accent-[var(--accent)]"
                onChange={(e) => {
                  setAt(Number(e.target.value));
                }}
              />
            </label>
            {moment === undefined ? null : (
              <dl
                className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
                data-testid="moment"
              >
                <dt className="text-text-muted">{t("timeline.replay.tasks")}</dt>
                <dd className="num">
                  {Object.entries(moment.tasks)
                    .map(([status, n]) => `${t(`plan.col.${status}` as MessageKey)} ${String(n)}`)
                    .join(", ") || "0"}
                </dd>
                <dt className="text-text-muted">{t("timeline.replay.agents")}</dt>
                <dd className="num">{moment.agents}</dd>
                <dt className="text-text-muted">{t("timeline.replay.prs")}</dt>
                <dd className="num">
                  {t("timeline.replay.prsValue", {
                    open: moment.prs.open,
                    merged: moment.prs.merged,
                  })}
                </dd>
                <dt className="text-text-muted">{t("timeline.replay.milestones")}</dt>
                <dd className="num">
                  {t("lobby.milestonesValue", {
                    done: moment.milestones.done,
                    total: moment.milestones.total,
                  })}
                </dd>
                <dt className="text-text-muted">{t("hud.needsYou")}</dt>
                <dd className="num">{moment.needsYou}</dd>
              </dl>
            )}
          </>
        )}
        <div>
          <Button size="sm" onClick={onClose}>
            {t("timeline.replay.close")}
          </Button>
        </div>
      </div>
    </DataPanel>
  );
};

/**
 * The Timeline (§1.15, §1.16): every event in plain words, newest first, virtualised so 10,000 scroll
 * smoothly; filters by kind, agent and task; the audit view; replay to any event (read-only).
 */
export const Timeline = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const f = useFormat();
  const hq = useHq();
  const state = useHqState((s) => s.connections[projectId]?.state);
  const { events, more, hasMore, busy, error } = useEvents(projectId);
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [agent, setAgent] = useState("");
  const [task, setTask] = useState("");
  const [audit, setAudit] = useState(false);
  const [replayTo, setReplayTo] = useState<number>();
  const [passkeys, setPasskeys] = useState<Map<string, string>>(new Map());
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const api = hq.api();
    if (api === undefined || !audit) return;
    void api.get<PasskeySummary[]>("/api/passkeys").then(
      (list) => {
        setPasskeys(new Map(list.map((p) => [p.id, p.name])));
      },
      () => undefined,
    );
  }, [hq, audit]);

  const filter: TimelineFilter = {
    kinds,
    audit,
    ...(agent === "" ? {} : { agent }),
    ...(task === "" ? {} : { task }),
  };
  const shown = events.filter((e) => matches(e, filter));
  const rows = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 12,
  });
  const items = rows.getVirtualItems();
  const lastIndex = items.at(-1)?.index ?? 0;
  // Near the end of what is loaded (or a filter left too little to fill the view): read older events.
  useEffect(() => {
    if (hasMore && !busy && (shown.length < 30 || lastIndex >= shown.length - 20)) void more();
  }, [hasMore, busy, shown.length, lastIndex, more]);

  const toggleKind = (kind: Kind): void => {
    setKinds(kinds.includes(kind) ? kinds.filter((k) => k !== kind) : [...kinds, kind]);
  };
  const agents = state === undefined ? [] : Object.values(state.agents);
  const tasks = state === undefined ? [] : Object.keys(state.tasks).sort();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3" role="group" aria-label={t("inbox.filters")}>
        <div className="flex flex-wrap gap-1.5">
          {KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={kinds.includes(kind)}
              onClick={() => {
                toggleKind(kind);
              }}
              className={[
                "inline-flex h-8 items-center rounded-sm border-2 px-2.5 text-xs",
                kinds.includes(kind)
                  ? "border-accent bg-accent text-on-accent"
                  : "border-border-input bg-surface text-text hover:bg-raised",
              ].join(" ")}
            >
              {t(KIND_LABEL[kind])}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("timeline.agent")}
            <select
              className="h-9 rounded-sm border-2 border-border-input bg-surface px-2 text-sm text-text"
              value={agent}
              onChange={(e) => {
                setAgent(e.target.value);
              }}
            >
              <option value="">{t("timeline.any")}</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("timeline.task")}
            <select
              className="h-9 rounded-sm border-2 border-border-input bg-surface px-2 text-sm text-text"
              value={task}
              onChange={(e) => {
                setTask(e.target.value);
              }}
            >
              <option value="">{t("timeline.any")}</option>
              {tasks.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <Switch label={t("timeline.audit")} checked={audit} onChange={setAudit} />
        </div>
      </div>
      {replayTo === undefined ? null : (
        <Replay
          projectId={projectId}
          upTo={replayTo}
          onClose={() => {
            setReplayTo(undefined);
          }}
        />
      )}
      <DataPanel>
        {error !== undefined ? <ErrorNote error={error} /> : null}
        <p className="sr-only" role="status">
          {t("timeline.count", { n: shown.length })}
        </p>
        {shown.length === 0 && !hasMore ? (
          <p className="text-sm text-text-muted">{t("timeline.none")}</p>
        ) : null}
        <div
          ref={scroller}
          className="h-[60vh] overflow-y-auto"
          data-testid="timeline"
          tabIndex={0}
          role="region"
          aria-label={t("screen.timeline")}
        >
          <ol className="relative w-full" style={{ height: rows.getTotalSize() }}>
            {items.map((item) => {
              const e = shown[item.index];
              if (e === undefined) return null;
              const { key, vars } = describeEvent(e, KEYS);
              // States in words, numbers grouped, agents by name — as everywhere else on the page.
              if (e.type === "task.status") {
                for (const name of ["from", "to"]) {
                  const v = vars[name];
                  if (typeof v === "string" && `plan.col.${v}` in en) {
                    vars[name] = t(`plan.col.${v}` as MessageKey);
                  }
                }
              }
              if (e.type === "agent.state" && typeof vars.status === "string") {
                const labels: Partial<Record<string, MessageKey>> = STATUS_LABEL;
                const label = labels[vars.status];
                if (label !== undefined) vars.status = t(label);
              }
              if (typeof vars.tokens === "number") vars.tokens = f.count(vars.tokens);
              for (const name of ["agentId", "fromId", "toId"]) {
                const id = vars[name];
                if (typeof id === "string" && state?.agents[id] !== undefined) {
                  vars[name] = state.agents[id].name;
                }
              }
              const passkey =
                e.type === "approval.confirmed" ? passkeys.get(e.passkeyId) : undefined;
              return (
                <li
                  key={e.id}
                  data-testid="event"
                  className="absolute top-0 left-0 flex w-full items-center gap-3 border-b border-border px-1 text-sm"
                  style={{ height: ROW, transform: `translateY(${String(item.start)}px)` }}
                >
                  <span className="num w-14 shrink-0 text-xs text-text-muted">#{e.id}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {t(key, vars)}
                    {passkey === undefined ? null : (
                      <span className="text-text-muted">
                        {" "}
                        {t("timeline.withPasskey", { name: passkey })}
                      </span>
                    )}
                  </span>
                  <span className="hidden text-xs text-text-muted sm:inline">
                    {state?.agents[e.actor]?.name ?? e.actor}
                  </span>
                  <span className="num shrink-0 text-xs text-text-muted">{f.dateTime(e.at)}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("timeline.replayHere", { id: e.id })}
                    onClick={() => {
                      setReplayTo(e.id);
                    }}
                  >
                    {t("timeline.replay")}
                  </Button>
                </li>
              );
            })}
          </ol>
        </div>
        {busy ? <p className="pt-2 text-xs text-text-muted">{t("app.loadingScreen")}</p> : null}
      </DataPanel>
    </div>
  );
};
