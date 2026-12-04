import { useFormat, useNow } from "../app/format.js";
import { useT } from "../app/prefs.js";
import { Link, projectPath } from "../app/router.js";
import { Kbd } from "../components/Kbd.js";
import { DataPanel } from "../components/Panel.js";
import { StatusGlyph, type Status } from "../components/StatusGlyph.js";
import { useHqState } from "../data/react.js";
import {
  idleReason,
  recentMerges,
  waitingForYou,
  workingNow,
  type IdleReason,
  type ProjectState,
} from "../data/selectors.js";
import type { MessageKey } from "../i18n/en.js";
import type { AgentStatus } from "@kdsah-hq/shared";

const AGENT_STATUS: Partial<Record<AgentStatus, Status>> = {
  working: "working",
  needs_input: "needsYou",
  stuck: "failed",
  provisioning: "waiting",
  signing_in: "waiting",
  idle: "waiting",
};

const IDLE: Record<IdleReason["kind"] | `paused.${"user" | "emergency" | "budget"}`, MessageKey> = {
  paused: "home.idle.paused.user",
  "paused.user": "home.idle.paused.user",
  "paused.emergency": "home.idle.paused.emergency",
  "paused.budget": "home.idle.paused.budget",
  rateLimit: "home.idle.rateLimitSoon",
  noTeam: "home.idle.noTeam",
  idle: "home.idle.idle",
};

/** What the team does right now; when nobody works, why. */
const Now = ({ state }: { state: ProjectState }) => {
  const t = useT();
  const f = useFormat();
  const working = workingNow(state);
  if (working.length === 0) {
    const why = idleReason(state);
    const text =
      why.kind === "paused"
        ? t(IDLE[`paused.${why.reason}`])
        : why.kind === "rateLimit" && why.resetAt !== undefined
          ? t("home.idle.rateLimit", { time: f.time(why.resetAt) })
          : t(IDLE[why.kind]);
    return (
      <p className="text-sm text-text-muted" data-testid="home-idle">
        {text}
      </p>
    );
  }
  return (
    <ul className="flex flex-col">
      {working.map(({ agent, position, task }) => (
        <li
          key={agent.id}
          className="flex items-start gap-3 border-b border-border py-2.5 last:border-b-0"
        >
          {position <= 9 ? <Kbd keys={String(position)} /> : <span className="w-6" />}
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-2">
              <StatusGlyph status={AGENT_STATUS[agent.status] ?? "working"} />
              <span className="font-medium">{agent.name}</span>
              <span className="text-xs text-text-muted">{agent.role}</span>
            </span>
            <span className="truncate text-xs text-text-muted">
              {task === undefined ? (
                t("home.noTask")
              ) : (
                <>
                  <span className="num">{task.id}</span> {task.title}
                </>
              )}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
};

const KIND: Record<string, MessageKey> = {
  spec: "kind.spec",
  team: "kind.team",
  merge: "kind.merge",
  milestone: "kind.milestone",
  question: "kind.question",
  access: "kind.access",
  auth: "kind.auth",
  budget: "kind.budget",
  escalation: "kind.escalation",
};

/** Open Inbox items, newest first; each leads to the Inbox. */
const Waiting = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const t = useT();
  const f = useFormat();
  const now = useNow();
  const items = waitingForYou(state);
  if (items.length === 0) {
    return <p className="text-sm text-text-muted">{t("home.nothingWaiting")}</p>;
  }
  return (
    <ul className="flex flex-col">
      {items.slice(0, 8).map((item) => (
        <li key={item.id} className="border-b border-border last:border-b-0">
          <Link
            href={projectPath(projectId, "inbox")}
            className="flex items-start gap-3 py-2.5 hover:bg-raised"
          >
            <StatusGlyph status="needsYou" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="line-clamp-2">{item.title}</span>
              <span className="flex gap-3 text-xs text-text-muted">
                <span>{t(KIND[item.kind] ?? "kind.question")}</span>
                <time dateTime={item.createdAt}>{f.ago(item.createdAt, now)}</time>
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
};

/** The last merged pull requests. */
const Merges = ({ state }: { state: ProjectState }) => {
  const t = useT();
  const f = useFormat();
  const now = useNow();
  const merged = recentMerges(state);
  if (merged.length === 0) return <p className="text-sm text-text-muted">{t("home.noMerges")}</p>;
  return (
    <ul className="flex flex-col">
      {merged.map((pr) => (
        <li
          key={pr.number}
          className="flex items-baseline gap-3 border-b border-border py-2.5 last:border-b-0"
        >
          <StatusGlyph status="passed" />
          <span className="num text-xs text-text-muted">#{pr.number}</span>
          <span className="line-clamp-2 min-w-0 flex-1">{pr.title}</span>
          <time className="text-xs text-text-muted" dateTime={pr.updatedAt}>
            {f.ago(pr.updatedAt, now)}
          </time>
        </li>
      ))}
    </ul>
  );
};

/** Home (§1.15): what is happening now, what waits for the user, recent merges. Plain and readable. */
export const Home = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const state = useHqState((s) => s.connections[projectId]?.state);
  if (state === undefined) {
    return <p className="text-sm text-text-muted">{t("app.loadingProject")}</p>;
  }
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <DataPanel title={t("home.now")}>
        <Now state={state} />
      </DataPanel>
      <DataPanel title={t("home.waiting")}>
        <Waiting projectId={projectId} state={state} />
      </DataPanel>
      <DataPanel title={t("home.merges")} className="lg:col-span-2">
        <Merges state={state} />
      </DataPanel>
    </div>
  );
};
