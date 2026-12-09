import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ClientEvent } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../app/errors.js";
import { useFormat } from "../app/format.js";
import { ErrorNote } from "../app/passkey.js";
import { useT } from "../app/prefs.js";
import { Button } from "../components/Button.js";
import { DataPanel } from "../components/Panel.js";
import { Switch } from "../components/Switch.js";
import { useHq, useHqState } from "../data/react.js";
import type { PasskeySummary } from "../data/passkey.js";
import type { ProjectState } from "../data/selectors.js";
import { en, type MessageKey } from "../i18n/en.js";
import { STATUS_LABEL } from "../shell/agent-status.js";
import { actorKey, labelVars } from "./timeline/labels.js";
import {
  describeEvent,
  KINDS,
  matches,
  mergeEvents,
  readNewest,
  type Kind,
  type TimelineFilter,
} from "./timeline/model.js";
import { eventsUpTo, momentOf, rebuild, type Moment } from "./timeline/replay.js";

const KEYS = new Set(Object.keys(en));
const PAGE = 200;
const ROW = 52;
/** Pages read on their own to fill a narrow filter; more only when asked. */
const AUTO_PAGES = 10;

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

/**
 * The project's events, newest first. The newest are read again at most once a second while the stream
 * moves (never cancelled by the next event), paging back until they meet what the list has, so a burst
 * leaves no gap; older pages are read on request. A failed read stops automatic reading until "Try
 * again" or a later successful read.
 */
const useEvents = (projectId: string) => {
  const hq = useHq();
  const t = useT();
  const [events, setEvents] = useState<ClientEvent[]>([]);
  const [next, setNext] = useState<number | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const lastEventId = useHqState((s) => s.connections[projectId]?.lastEventId ?? 0);
  const head = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inFlight = useRef(false);
  const older = useRef(false);

  const reader = useCallback(() => {
    const api = hq.api();
    return api === undefined
      ? undefined
      : (before: number | undefined, limit: number) => api.events(projectId, before, limit);
  }, [hq, projectId]);

  const refresh = useCallback(async (): Promise<void> => {
    const read = reader();
    if (read === undefined || inFlight.current) return;
    inFlight.current = true;
    try {
      const got = await readNewest(read, head.current, PAGE);
      const newest = got.events[0]?.id;
      if (newest !== undefined && got.complete) head.current = Math.max(head.current, newest);
      setEvents((old) => mergeEvents(got.events, old));
      setNext((n) => (n === undefined ? got.nextBefore : n));
      setError(undefined);
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      inFlight.current = false;
    }
  }, [reader, t]);

  // Throttled: the first read at once, then at most one a second while new events arrive.
  useEffect(() => {
    if (timer.current !== undefined) return;
    timer.current = setTimeout(
      () => {
        timer.current = undefined;
        void refresh();
      },
      head.current === 0 ? 0 : 1000,
    );
  }, [lastEventId, refresh]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  const more = useCallback(async (): Promise<void> => {
    const read = reader();
    if (read === undefined || older.current || next === null || next === undefined) return;
    older.current = true;
    setBusy(true);
    try {
      const page = await read(next, PAGE);
      setEvents((old) => {
        const tail = old.at(-1)?.id ?? Number.POSITIVE_INFINITY;
        return [...old, ...page.events.filter((e) => e.id < tail)];
      });
      setNext(page.nextBefore);
      setError(undefined);
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      older.current = false;
      setBusy(false);
    }
  }, [next, reader, t]);

  return {
    events,
    more,
    retry: refresh,
    hasMore: next !== null && next !== undefined,
    busy,
    error,
  };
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
  const [readError, setReadError] = useState<ErrorText>();
  useEffect(() => {
    const api = hq.api();
    if (api === undefined) {
      setReadError({ lead: t("app.noToken") });
      return;
    }
    let live = true;
    setEvents(undefined);
    setReadError(undefined);
    setAt(upTo);
    eventsUpTo((before, limit) => api.events(projectId, before, limit), upTo).then(
      (list) => {
        if (live) setEvents(list);
      },
      (e: unknown) => {
        if (live) setReadError(errorText(t, e));
      },
    );
    return () => {
      live = false;
    };
  }, [hq, projectId, upTo, t]);
  // A rebuild per slider position: its moment, or why the log could not be replayed (no side effects).
  const result = useMemo((): { moment?: Moment; error?: ErrorText } => {
    if (events === undefined) return {};
    try {
      return { moment: momentOf(rebuild(events.filter((e) => e.id <= at))) };
    } catch {
      return { error: { lead: t("timeline.replay.failed") } };
    }
  }, [events, at, t]);
  const error = readError ?? result.error;
  const moment = result.moment;
  return (
    <DataPanel title={t("timeline.replay.title", { id: at })}>
      <div className="flex flex-col gap-3" data-testid="replay">
        <p className="text-xs text-text-muted">{t("timeline.replay.body")}</p>
        {error !== undefined ? <ErrorNote error={error} /> : null}
        {events === undefined ? (
          error === undefined ? (
            <p className="text-sm text-text-muted">{t("app.loadingScreen")}</p>
          ) : null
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

/** What an audit row is about: the Inbox item's title, or the grant's kind and value. */
const subjectOf = (e: ClientEvent, state: ProjectState | undefined): string | undefined => {
  if (state === undefined) return undefined;
  if (e.type === "approval.confirmed" || e.type === "action.resolved") {
    return e.actionId === undefined ? undefined : state.actions[e.actionId]?.title;
  }
  if (e.type === "access.revoked") {
    const grant = state.grants[e.grantId];
    return grant === undefined ? undefined : `${grant.kind} ${grant.value}`;
  }
  return undefined;
};

/**
 * The Timeline (§1.15, §1.16): every event in plain words, newest first, virtualised so 10,000 scroll
 * smoothly; filters by kind, agent and task; the audit view; replay to any event (read-only).
 */
/**
 * How a decision was confirmed, for the audit line (ADR 0045, ADR 0082): with a passkey, inside the window
 * a passkey opened, or let through by the user's "never".
 */
const passkeyNote = (
  t: ReturnType<typeof useT>,
  passkeys: ReadonlyMap<string, string>,
  id: string,
): string => {
  const nameOf = (key: string): string => passkeys.get(key) ?? t("timeline.removedPasskey");
  if (id === "policy:never") return t("timeline.passkeyNever");
  if (id.startsWith("window:")) {
    return t("timeline.passkeyWindow", { name: nameOf(id.slice("window:".length)) });
  }
  return t("timeline.withPasskey", { name: nameOf(id) });
};

export const Timeline = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const f = useFormat();
  const hq = useHq();
  const state = useHqState((s) => s.connections[projectId]?.state);
  const { events, more, retry, hasMore, busy, error } = useEvents(projectId);
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [agent, setAgent] = useState("");
  const [task, setTask] = useState("");
  const [audit, setAudit] = useState(false);
  const [replayTo, setReplayTo] = useState<number>();
  const [passkeys, setPasskeys] = useState<Map<string, string>>(new Map());
  const [autoPages, setAutoPages] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);

  // Passkey names for every confirmation shown (the list and the audit).
  useEffect(() => {
    const api = hq.api();
    if (api === undefined) return;
    void api.get<PasskeySummary[]>("/api/passkeys").then(
      (list) => {
        setPasskeys(new Map(list.map((p) => [p.id, p.name])));
      },
      () => undefined,
    );
  }, [hq]);

  const shown = useMemo(() => {
    const filter: TimelineFilter = {
      kinds,
      audit,
      ...(agent === "" ? {} : { agent }),
      ...(task === "" ? {} : { task }),
    };
    return events.filter((e) => matches(e, filter));
  }, [events, kinds, agent, task, audit]);

  // A new filter may read a few pages on its own again.
  useEffect(() => {
    setAutoPages(0);
  }, [kinds, agent, task, audit]);

  const rows = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 12,
  });
  const items = rows.getVirtualItems();
  const lastIndex = items.at(-1)?.index ?? 0;
  // Near the end of what is loaded, or a filter left too little: read older events — a few pages on
  // their own, more on request; never after a failure.
  useEffect(() => {
    if (!hasMore || busy || error !== undefined || autoPages >= AUTO_PAGES) return;
    if (shown.length < 30 || lastIndex >= shown.length - 20) {
      setAutoPages((n) => n + 1);
      void more();
    }
  }, [hasMore, busy, error, autoPages, shown.length, lastIndex, more]);

  // New events on top keep the row being read in place (rows are positioned, so the browser cannot).
  const top = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const first = shown[0]?.id;
    const el = scroller.current;
    const before = top.current;
    if (el !== null && before !== undefined && first !== undefined && first > before) {
      const added = shown.findIndex((e) => e.id <= before);
      if (el.scrollTop > 0 && added > 0) el.scrollTop += added * ROW;
    }
    top.current = first;
  }, [shown]);

  const toggleKind = (kind: Kind): void => {
    setKinds(kinds.includes(kind) ? kinds.filter((k) => k !== kind) : [...kinds, kind]);
  };
  const agents = state === undefined ? [] : Object.values(state.agents);
  const tasks =
    state === undefined
      ? []
      : Object.values(state.tasks).sort((a, b) =>
          a.id.localeCompare(b.id, undefined, { numeric: true }),
        );
  const name = (id: string): string | undefined => state?.agents[id]?.name;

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
              className="h-9 max-w-64 rounded-sm border-2 border-border-input bg-surface px-2 text-sm text-text"
              value={task}
              onChange={(e) => {
                setTask(e.target.value);
              }}
            >
              <option value="">{t("timeline.any")}</option>
              {tasks.map((tk) => (
                <option key={tk.id} value={tk.id}>
                  {tk.id} · {tk.title}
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
        {error !== undefined ? (
          <div className="mb-2 flex flex-col items-start gap-2">
            <ErrorNote error={error} alert />
            <Button size="sm" onClick={() => void retry()}>
              {t("conn.retry")}
            </Button>
          </div>
        ) : null}
        <p className="mb-2 text-xs text-text-muted" data-testid="timeline-count">
          {t("timeline.count", { n: f.count(shown.length) })}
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
              labelVars(e, vars, t);
              // States in words, numbers grouped, money as money, agents by name.
              if (e.type === "task.status") {
                for (const field of ["from", "to"]) {
                  const v = vars[field];
                  if (typeof v === "string" && `plan.col.${v}` in en) {
                    vars[field] = t(`plan.col.${v}` as MessageKey);
                  }
                }
              }
              if (e.type === "agent.state" && typeof vars.status === "string") {
                const labels: Partial<Record<string, MessageKey>> = STATUS_LABEL;
                // Waiting on the lead is not waiting for the user (ADR 0087).
                const label =
                  e.status === "needs_input" && e.reason === "ask_lead"
                    ? "agent.askLead"
                    : labels[vars.status];
                if (label !== undefined) vars.status = t(label);
              }
              if (e.type === "budget.warning") vars.spent = f.usd(e.spentUsd);
              if (typeof vars.tokens === "number") vars.tokens = f.count(vars.tokens);
              for (const field of ["agentId", "fromId", "toId"]) {
                const id = vars[field];
                if (typeof id === "string") vars[field] = name(id) ?? id;
              }
              const subject = subjectOf(e, state);
              const passkey =
                e.type === "approval.confirmed" ? passkeyNote(t, passkeys, e.passkeyId) : undefined;
              const actor = actorKey(e.actor);
              return (
                <li
                  key={e.id}
                  data-testid="event"
                  aria-posinset={item.index + 1}
                  aria-setsize={shown.length}
                  className="absolute top-0 left-0 flex w-full items-center gap-3 border-b border-border px-1 text-sm"
                  style={{ height: ROW, transform: `translateY(${String(item.start)}px)` }}
                >
                  <span className="num w-14 shrink-0 text-xs text-text-muted">#{e.id}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {t(key, vars)}
                    {subject === undefined ? null : (
                      <span className="text-text-muted" lang="en">
                        {" "}
                        — {subject}
                      </span>
                    )}
                    {passkey === undefined ? null : (
                      <span className="text-text-muted"> {passkey}</span>
                    )}
                  </span>
                  <span className="hidden text-xs text-text-muted sm:inline">
                    {name(e.actor) ?? (actor === undefined ? e.actor : t(actor))}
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
        {hasMore && !busy && autoPages >= AUTO_PAGES ? (
          <div className="pt-2">
            <Button
              size="sm"
              onClick={() => {
                setAutoPages(0);
              }}
            >
              {t("timeline.older")}
            </Button>
          </div>
        ) : null}
      </DataPanel>
    </div>
  );
};
