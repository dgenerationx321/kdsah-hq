import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { AgentView, MessageHistoryRow, MessagesPage } from "@kdsah-hq/shared";
import { closeAgent, useUi } from "../app/controls.js";
import { errorText, type ErrorText } from "../app/errors.js";
import { useFormat } from "../app/format.js";
import { ErrorNote } from "../app/passkey.js";
import { useT } from "../app/prefs.js";
import { Button } from "../components/Button.js";
import { ChunkBoundary } from "../components/ChunkBoundary.js";
import { Dialog, DialogClose } from "../components/Dialog.js";
import { Sheet } from "../components/Sheet.js";
import { StatusBadge } from "../components/StatusGlyph.js";
import { ApiError } from "../data/api.js";
import { useHq, useHqState } from "../data/react.js";
import type { ProjectState } from "../data/selectors.js";
import type { MessageKey } from "../i18n/en.js";
import { agentCost, currentTask } from "../screens/team/model.js";
import { AGENT_STATUS, STATUS_LABEL } from "./agent-status.js";
import { ChunkFailed } from "./ChunkFailed.js";

/** xterm.js is its own chunk, loaded when a drawer with a live terminal opens (§1.16). */
const TerminalView = lazy(() =>
  import("./terminal/TerminalView.js").then((m) => ({ default: m.TerminalView })),
);

/**
 * The agent's live terminal (ADR 0012): history from the daemon's mirror, then chunks; read-only. On a
 * session host that does not outlive HQ (node-pty on Windows) the drawer says so.
 */
const Terminal = ({ projectId, agent }: { projectId: string; agent: AgentView }) => {
  const t = useT();
  const hq = useHq();
  const sessions = useHqState((s) => s.connections[projectId]?.meta?.sessions);
  const follow = useCallback(
    (listener: Parameters<typeof hq.terminal>[2]) => hq.terminal(projectId, agent.id, listener),
    [hq, projectId, agent.id],
  );
  return (
    <section className="flex flex-col gap-2" aria-labelledby="drawer-terminal">
      <h3 id="drawer-terminal" className="text-sm">
        {t("drawer.terminal")}
      </h3>
      {sessions === null ? (
        <p className="text-sm text-text-muted">{t("drawer.terminal.notHere")}</p>
      ) : agent.status === "stopped" ? (
        <p className="text-sm text-text-muted">{t("drawer.terminal.stopped")}</p>
      ) : (
        <>
          <ChunkBoundary fallback={(reload) => <ChunkFailed reload={reload} />}>
            <Suspense
              fallback={<p className="text-xs text-text-muted">{t("app.loadingScreen")}</p>}
            >
              <TerminalView
                follow={follow}
                label={t("drawer.terminal.label", { name: agent.name })}
              />
            </Suspense>
          </ChunkBoundary>
          <p className="text-xs text-text-muted">
            {t(
              sessions?.survivesRestart === false
                ? "drawer.terminal.readOnlyStops"
                : "drawer.terminal.readOnly",
            )}
          </p>
        </>
      )}
    </section>
  );
};

/** A task's latest handoff, as `GET /tasks/:taskId/handoff` returns it (ADR 0053). */
interface Handoff {
  summary: string;
  howToTest: string[];
  risky: string[];
  leftOut: string[];
  at: string;
}

/** The task the agent holds and its last handoff (what was done, how to test, what is risky). */
const TaskPart = ({
  projectId,
  agent,
  state,
}: {
  projectId: string;
  agent: AgentView;
  state: ProjectState;
}) => {
  const t = useT();
  const hq = useHq();
  const task = currentTask(state, agent.id);
  const [handoff, setHandoff] = useState<Handoff | null>();
  const [error, setError] = useState<ErrorText>();
  // Read again when the task's state moves (a new handoff comes with a push).
  const key = task === undefined ? undefined : `${task.id}:${task.status}:${task.updatedAt}`;
  useEffect(() => {
    const api = hq.api();
    if (task === undefined || api === undefined) return;
    let live = true;
    setHandoff(undefined);
    setError(undefined);
    api
      .get<Handoff>(
        `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}/handoff`,
      )
      .then(
        (h) => {
          if (live) setHandoff(h);
        },
        (e: unknown) => {
          if (!live) return;
          if (e instanceof ApiError && e.code === "NOT_FOUND") setHandoff(null);
          else setError(errorText(t, e));
        },
      );
    return () => {
      live = false;
    };
    // `key` stands for the task's identity and progress.
  }, [hq, projectId, key, t]);

  return (
    <section className="flex flex-col gap-2" aria-labelledby="drawer-task">
      <h3 id="drawer-task" className="text-sm">
        {t("drawer.task")}
      </h3>
      {task === undefined ? (
        <p className="text-sm text-text-muted">{t("drawer.noTask")}</p>
      ) : (
        <div className="flex flex-col gap-2 text-sm" data-testid="drawer-task">
          <p>
            <span className="num text-text-muted">{task.id}</span>{" "}
            <span className="font-medium" lang="en">
              {task.title}
            </span>
          </p>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
            <span>{t(`plan.col.${task.status}`)}</span>
            {task.branch === undefined ? null : <span className="num">{task.branch}</span>}
            {task.prNumber === undefined ? null : (
              <span className="num">{t("plan.pr", { n: task.prNumber })}</span>
            )}
          </p>
          {error !== undefined ? (
            <ErrorNote error={error} />
          ) : handoff === undefined ? (
            <p className="text-xs text-text-muted">{t("app.loadingScreen")}</p>
          ) : handoff === null ? (
            <p className="text-xs text-text-muted">{t("drawer.noHandoff")}</p>
          ) : (
            <div
              className="flex flex-col gap-1.5 rounded-sm border border-border p-3"
              data-testid="handoff"
            >
              <p className="text-xs font-medium">{t("drawer.handoff")}</p>
              <p lang="en">{handoff.summary}</p>
              <HandoffList title={t("drawer.howToTest")} items={handoff.howToTest} />
              <HandoffList title={t("drawer.risky")} items={handoff.risky} />
              <HandoffList title={t("drawer.leftOut")} items={handoff.leftOut} />
            </div>
          )}
        </div>
      )}
    </section>
  );
};

const HandoffList = ({ title, items }: { title: string; items: string[] }) =>
  items.length === 0 ? null : (
    <div className="text-xs">
      <p className="text-text-muted">{title}</p>
      <ul className="list-disc pl-5" lang="en">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );

/** Messages to and from the agent, newest first, read in pages (ADR 0008, ADR 0045). */
const Messages = ({
  projectId,
  agent,
  state,
}: {
  projectId: string;
  agent: AgentView;
  state: ProjectState;
}) => {
  const t = useT();
  const f = useFormat();
  const hq = useHq();
  const [rows, setRows] = useState<MessageHistoryRow[]>();
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<ErrorText>();
  const [busy, setBusy] = useState(false);
  /** Bumped by each fresh read, so an older page asked for before it is dropped. */
  const generation = useRef(0);
  // Any new event may be a message (one to the user settles at once and never sits in the
  // projection): read again from the newest, at most every 400 ms while events stream in.
  const lastEventId = useHqState((s) => s.connections[projectId]?.lastEventId ?? 0);
  const first = rows === undefined;
  useEffect(() => {
    const api = hq.api();
    if (api === undefined) return;
    let live = true;
    const read = (): void => {
      const mine = ++generation.current;
      api.messages(projectId, { agent: agent.id, limit: 30 }).then(
        (page: MessagesPage) => {
          if (!live || mine !== generation.current) return;
          setRows(page.messages);
          setNext(page.nextBefore);
          setError(undefined);
        },
        (e: unknown) => {
          if (live) setError(errorText(t, e));
        },
      );
    };
    const timer = setTimeout(read, first ? 0 : 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `first` only picks the delay; it must not cause a read of its own.
  }, [hq, projectId, agent.id, lastEventId, t]);

  const older = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined || next === null || busy) return;
    const mine = generation.current;
    setBusy(true);
    try {
      const page = await api.messages(projectId, { agent: agent.id, before: next, limit: 30 });
      // A fresh read came in meanwhile: this page no longer follows the list.
      if (mine !== generation.current) return;
      setRows((r) => {
        const seen = new Set((r ?? []).map((m) => m.id));
        return [...(r ?? []), ...page.messages.filter((m) => !seen.has(m.id))];
      });
      setNext(page.nextBefore);
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  const who = (id: string): string =>
    id === "user"
      ? t("drawer.from.user")
      : id === "hq"
        ? "HQ"
        : id === "lead"
          ? t("drawer.from.lead")
          : (state.agents[id]?.name ?? id);

  return (
    <section className="flex flex-col gap-2" aria-labelledby="drawer-messages">
      <h3 id="drawer-messages" className="text-sm">
        {t("drawer.messages")}
      </h3>
      {error !== undefined ? <ErrorNote error={error} /> : null}
      {rows === undefined ? (
        <p className="text-xs text-text-muted">{t("app.loadingScreen")}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-text-muted">{t("drawer.noMessages")}</p>
      ) : (
        <ol className="flex flex-col gap-2" data-testid="drawer-messages">
          {rows.map((m) => (
            <li
              key={m.id}
              className="flex flex-col gap-0.5 border-b border-border pb-2 text-sm last:border-b-0"
            >
              <span className="flex flex-wrap gap-x-2 text-xs text-text-muted">
                <span className="font-medium text-text">
                  {who(m.fromId)} → {who(m.toId)}
                </span>
                <span>{t(`drawer.kind.${m.kind}` as MessageKey)}</span>
                <span className="num">{f.dateTime(m.at)}</span>
              </span>
              <span className="break-words whitespace-pre-wrap" lang="en">
                {m.body}
              </span>
            </li>
          ))}
        </ol>
      )}
      {next === null ? null : (
        <div>
          <Button size="sm" disabled={busy} aria-busy={busy} onClick={() => void older()}>
            {t("drawer.older")}
          </Button>
        </div>
      )}
    </section>
  );
};

/** Tokens and spend (ADR 0032): API spend counts against budgets; subscription use shows its equivalent. */
const Cost = ({ agent, state }: { agent: AgentView; state: ProjectState }) => {
  const t = useT();
  const f = useFormat();
  const row = agentCost(state, agent.id);
  return (
    <section className="flex flex-col gap-1" aria-labelledby="drawer-cost">
      <h3 id="drawer-cost" className="text-sm">
        {t("drawer.cost")}
      </h3>
      {row === undefined ? (
        <p className="text-sm text-text-muted">{t("drawer.noCost")}</p>
      ) : (
        <dl
          className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-sm"
          data-testid="drawer-cost"
        >
          <dt className="text-text-muted">{t("drawer.cost.api")}</dt>
          <dd className="num">{f.usd(row.apiUsd)}</dd>
          <dt className="text-text-muted">{t("drawer.cost.equivalent")}</dt>
          <dd className="num">{f.usd(row.equivalentUsd)}</dd>
          <dt className="text-text-muted">{t("drawer.cost.tokens")}</dt>
          <dd className="num">
            {t("drawer.cost.tokensValue", {
              input: f.count(row.inputTokens + row.cacheRead + row.cacheWrite),
              output: f.count(row.outputTokens),
            })}
          </dd>
        </dl>
      )}
    </section>
  );
};

/** Stop this agent (ADR 0044), confirmed: it leaves the team; the lead cannot be stopped. */
const Stop = ({ projectId, agent }: { projectId: string; agent: AgentView }) => {
  const t = useT();
  const hq = useHq();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const cancel = useRef<HTMLButtonElement>(null);
  if (agent.status === "stopped") return null;
  if (agent.role === "lead") {
    return <p className="text-xs text-text-muted">{t("drawer.stop.lead")}</p>;
  }
  const stop = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.send(
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agent.id)}/stop`,
      );
      setOpen(false);
      closeAgent();
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <div>
        <Button
          variant="danger"
          size="sm"
          onClick={() => {
            setError(undefined);
            setOpen(true);
          }}
        >
          {t("drawer.stop")}
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        initialFocus={cancel}
        title={t("drawer.stop.title", { name: agent.name })}
        description={t("drawer.stop.body")}
        body={error === undefined ? undefined : <ErrorNote error={error} alert />}
      >
        <DialogClose asChild>
          <Button ref={cancel}>{t("action.cancel")}</Button>
        </DialogClose>
        <Button variant="danger" disabled={busy} aria-busy={busy} onClick={() => void stop()}>
          {t("drawer.stop.confirm")}
        </Button>
      </Dialog>
    </div>
  );
};

/**
 * The agent drawer (§1.15): who the agent is and what it does now — its task and last handoff, its
 * messages, its cost, its live terminal — and stopping it.
 */
export const AgentDrawer = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const drawer = useUi((s) => s.drawer);
  const state = useHqState((s) => s.connections[projectId]?.state);
  const open = drawer?.projectId === projectId;
  const agent = open && state !== undefined ? state.agents[drawer.agentId] : undefined;
  // An agent HQ does not know (any more): nothing to show, so the drawer does not stay pending.
  useEffect(() => {
    if (open && state !== undefined && agent === undefined) closeAgent();
  }, [open, state, agent]);
  const status = agent === undefined ? undefined : AGENT_STATUS[agent.status];
  return (
    <Sheet
      open={open && agent !== undefined}
      onOpenChange={(next) => {
        if (!next) closeAgent();
      }}
      title={agent?.name ?? ""}
      description={
        agent === undefined ? "" : t("drawer.subtitle", { role: agent.role, cli: agent.cli })
      }
      closeLabel={t("action.close")}
      closeText={t("key.esc")}
    >
      {agent === undefined || state === undefined ? null : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={status ?? "stopped"} label={t(STATUS_LABEL[agent.status])} />
            {agent.modelTier === undefined ? null : (
              <span className="text-xs text-text-muted">
                {t(`inbox.team.tier.${agent.modelTier}`)}
              </span>
            )}
          </div>
          <Terminal projectId={projectId} agent={agent} />
          <TaskPart projectId={projectId} agent={agent} state={state} />
          <Cost agent={agent} state={state} />
          <Messages projectId={projectId} agent={agent} state={state} />
          <Stop projectId={projectId} agent={agent} />
        </>
      )}
    </Sheet>
  );
};
