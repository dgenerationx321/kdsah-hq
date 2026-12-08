import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ActionKind, ActionRow } from "@kdsah-hq/shared";
import { useFormat, useNow } from "../app/format.js";
import { openItemIds, useSeenInInbox } from "../components/attention.js";
import { useT } from "../app/prefs.js";
import { DataPanel } from "../components/Panel.js";
import { Segmented } from "../components/Segmented.js";
import { StatusGlyph } from "../components/StatusGlyph.js";
import { useHqState } from "../data/react.js";
import type { ProjectState } from "../data/selectors.js";
import type { MessageKey } from "../i18n/en.js";
import { EscalationCard, MergeCard } from "./inbox/MergeCard.js";
import {
  INBOX_KINDS,
  inboxItems,
  isNotice,
  isRevert,
  openCounts,
  type StatusFilter,
} from "./inbox/model.js";
import { DecidedContext, ResolvedLine } from "./inbox/parts.js";
import { AccessCard, NoticeCard, QuestionCard } from "./inbox/SimpleCards.js";
import { MilestoneCard, SpecCard } from "./inbox/SpecCard.js";
import { TeamCard } from "./inbox/TeamCard.js";

const KIND: Record<ActionKind, MessageKey> = {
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

/** The card for an item's kind (P3-05 part B): each decides through the passkey. */
const Card = ({
  projectId,
  action,
  state,
}: {
  projectId: string;
  action: ActionRow;
  state: ProjectState;
}) => {
  const props = { projectId, action, state };
  if (isNotice(action)) return <NoticeCard {...props} />;
  switch (action.kind) {
    case "spec":
      return <SpecCard {...props} />;
    case "team":
      return <TeamCard {...props} />;
    case "merge":
      return <MergeCard {...props} />;
    case "milestone":
      return <MilestoneCard {...props} />;
    case "question":
      return <QuestionCard {...props} />;
    case "access":
      return <AccessCard {...props} />;
    case "escalation":
      return <EscalationCard {...props} />;
    case "auth":
    case "budget":
      return <NoticeCard {...props} />;
  }
};

/** One item: a header that opens its card, and the card while open. */
const Item = ({
  projectId,
  action,
  state,
  expanded,
  mounted,
  onToggle,
}: {
  projectId: string;
  action: ActionRow;
  state: ProjectState;
  expanded: boolean;
  /** Opened before: the card stays mounted while closed, so typed answers and notes survive. */
  mounted: boolean;
  onToggle: () => void;
}) => {
  const t = useT();
  const f = useFormat();
  const now = useNow();
  const id = useId();
  const open = action.status === "open";
  const agent =
    action.agentId === undefined
      ? undefined
      : (state.agents[action.agentId]?.name ?? action.agentId);
  return (
    <li className="border-b border-border last:border-b-0" data-testid="inbox-item">
      <h3 className="text-base">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={`${id}-card`}
          data-inbox-header
          data-action-id={action.id}
          onClick={onToggle}
          // The heading carries the outline; its text is content (an agent's words), set in the UI face.
          className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-3 text-left font-ui text-sm hover:bg-raised"
        >
          <StatusGlyph status={open ? "needsYou" : "passed"} />
          <span
            className={[
              "rounded-sm px-1.5 py-0.5 font-display text-xs",
              open ? "bg-accent text-on-accent" : "border border-border text-text-muted",
            ].join(" ")}
          >
            {isRevert(action) ? t("inbox.kind.revert") : t(KIND[action.kind])}
          </span>
          <span className="min-w-0 flex-1 font-medium break-words" lang="en">
            {action.title}
          </span>
          <span className="flex items-center gap-3 text-xs text-text-muted">
            {agent === undefined ? null : <span>{agent}</span>}
            <span className="num">{f.ago(action.createdAt, now)}</span>
            <span className="sr-only">{t(open ? "inbox.open" : "inbox.resolved")}</span>
          </span>
        </button>
      </h3>
      <div id={`${id}-card`} hidden={!expanded} className="pb-4 pl-6">
        {expanded || mounted ? (
          <div className="flex flex-col gap-3">
            <ResolvedLine action={action} />
            <Card projectId={projectId} action={action} state={state} />
          </div>
        ) : null}
      </div>
    </li>
  );
};

/** The item a link names (`/p/:id/inbox#<actionId>`, from a Telegram message: §1.18, ADR 0063). */
const linkedItem = (): string | undefined => {
  try {
    const id = decodeURIComponent(window.location.hash.slice(1));
    return id === "" ? undefined : id;
  } catch {
    return undefined;
  }
};

/**
 * The Inbox (§1.9, §1.15): one list, newest first, with filters; every item opens its own card, and
 * every decision is confirmed with the passkey bound to exactly it (ADR 0011). A link may name one
 * item: it opens, shown even when already resolved, and takes focus.
 */
export const Inbox = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const state = useHqState((s) => s.connections[projectId]?.state);
  // Open, every waiting item counts as seen: the Needs you counter and the badge stop pulsing (ADR 0074).
  useSeenInInbox(projectId, openItemIds(state?.actions));
  const [status, setStatus] = useState<StatusFilter>("open");
  const [kinds, setKinds] = useState<ActionKind[]>([]);
  // The item the user opened (or a link named); until they choose, the newest open one.
  const [linked] = useState(linkedItem);
  const [chosen, setChosen] = useState<string | null>();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [announce, setAnnounce] = useState("");
  // An item just decided: once it leaves the list, focus moves to the next item (or the list). The
  // decision's answer and the event that removes the item can come in either order.
  const leaving = useRef<string | undefined>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const visibleIds =
    state === undefined
      ? ""
      : inboxItems(state, { status, kinds })
          .map((a) => a.id)
          .join(" ");
  const visible = useRef(visibleIds);
  visible.current = visibleIds;
  const focusNext = useCallback(() => {
    // Only when focus is lost or still in the list: the user may have moved on meanwhile.
    const active = document.activeElement;
    const lost = active === null || active === document.body;
    if (!lost && list.current?.contains(active) !== true) return;
    const next = list.current?.querySelector<HTMLElement>("[data-inbox-header]");
    (next ?? list.current)?.focus();
  }, []);
  const onDecided = useCallback(
    (action: ActionRow) => {
      setAnnounce(t("inbox.decided", { title: action.title }));
      if (visible.current.split(" ").includes(action.id)) {
        leaving.current = action.id;
      } else {
        // Already gone (the event came first): move on once this render is on screen.
        requestAnimationFrame(focusNext);
      }
    },
    [t, focusNext],
  );
  // A changed filter starts afresh: an item decided under the old one is not "leaving" any more.
  useEffect(() => {
    leaving.current = undefined;
  }, [status, kinds]);
  useEffect(() => {
    const id = leaving.current;
    if (id === undefined || visibleIds.split(" ").includes(id)) return;
    leaving.current = undefined;
    focusNext();
  }, [visibleIds, focusNext]);

  // A linked item, applied once when the project has loaded: it opens (shown with the resolved ones if it
  // is already decided) and then takes focus. A link to an item this project does not have changes
  // nothing: the newest open item opens as usual.
  const link = useRef<"waiting" | "focus" | "done">(linked === undefined ? "done" : "waiting");
  const linkedStatus = linked === undefined ? undefined : state?.actions[linked]?.status;
  const loaded = state !== undefined;
  useEffect(() => {
    if (link.current !== "waiting" || !loaded || linked === undefined) return;
    if (linkedStatus === undefined) {
      link.current = "done";
      return;
    }
    link.current = "focus";
    setChosen(linked);
    if (linkedStatus !== "open") setStatus("all");
  }, [loaded, linked, linkedStatus]);
  useEffect(() => {
    if (link.current !== "focus" || linked === undefined || !visibleIds.split(" ").includes(linked))
      return;
    link.current = "done";
    const header = list.current?.querySelector<HTMLElement>(
      `[data-action-id="${CSS.escape(linked)}"]`,
    );
    // Focus scrolls it into view.
    header?.focus();
  }, [linked, visibleIds]);

  if (state === undefined) {
    return <p className="text-sm text-text-muted">{t("app.loadingProject")}</p>;
  }
  const items = inboxItems(state, { status, kinds });
  const counts = openCounts(state);
  const expanded =
    chosen === undefined ? items.find((a) => a.status === "open")?.id : (chosen ?? undefined);

  const toggleKind = (kind: ActionKind): void => {
    setKinds(kinds.includes(kind) ? kinds.filter((k) => k !== kind) : [...kinds, kind]);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3" role="group" aria-label={t("inbox.filters")}>
        <Segmented<StatusFilter>
          label={t("inbox.show")}
          value={status}
          onChange={setStatus}
          options={[
            { value: "open", label: t("inbox.filter.open") },
            { value: "resolved", label: t("inbox.filter.resolved") },
            { value: "all", label: t("inbox.filter.all") },
          ]}
        />
        <div className="flex flex-wrap gap-1.5">
          {INBOX_KINDS.map((kind) => {
            const on = kinds.includes(kind);
            const n = counts[kind] ?? 0;
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  toggleKind(kind);
                }}
                className={[
                  "inline-flex h-8 items-center gap-1.5 rounded-sm border-2 px-2.5 text-xs",
                  on
                    ? "border-accent bg-accent text-on-accent"
                    : "border-border-input bg-surface text-text hover:bg-raised",
                ].join(" ")}
              >
                {t(KIND[kind])}
                {n === 0 ? null : <span className="num">{n}</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div ref={list} tabIndex={-1} className="outline-none">
        <DataPanel>
          <p className="sr-only" role="status">
            {announce === "" ? t("inbox.count", { n: items.length }) : announce}
          </p>
          {items.length === 0 ? (
            <p className="text-sm text-text-muted" data-testid="inbox-empty">
              {t(status === "open" && kinds.length === 0 ? "inbox.empty" : "inbox.emptyFiltered")}
            </p>
          ) : (
            <DecidedContext value={onDecided}>
              <ul data-testid="inbox">
                {items.map((action) => (
                  <Item
                    key={action.id}
                    projectId={projectId}
                    action={action}
                    state={state}
                    expanded={expanded === action.id}
                    mounted={opened.has(action.id)}
                    onToggle={() => {
                      setAnnounce("");
                      if (expanded !== undefined) setOpened(new Set([...opened, expanded]));
                      setChosen(expanded === action.id ? null : action.id);
                    }}
                  />
                ))}
              </ul>
            </DecidedContext>
          )}
        </DataPanel>
      </div>
    </div>
  );
};
