import { useRef } from "react";
import type { AgentView, SpecRow } from "@kdsah-hq/shared";
import { openAgent, openPalette } from "../../app/controls.js";
import { useT } from "../../app/prefs.js";
import { Link, projectPath } from "../../app/router.js";
import { RunToggle } from "../../app/run.js";
import { Button } from "../../components/Button.js";
import { DataPanel } from "../../components/Panel.js";
import { StatusBadge, type Status } from "../../components/StatusGlyph.js";
import { teamOrder, type ProjectState } from "../../data/selectors.js";
import type { MessageKey } from "../../i18n/en.js";
import { agentStatusLabel, agentStatusShape } from "../../shell/agent-status.js";
import { LeadChat } from "./LeadChat.js";

/**
 * The office's right panel (the redesign, R5): the team at a glance, the lead's card and the quick
 * actions. Every row and button does what it says: a row opens the agent's drawer and, while pointed
 * at or focused, marks the agent in the office.
 */

const SPEC: Record<SpecRow["status"], { status: Status; label: MessageKey }> = {
  none: { status: "waiting", label: "prd.spec.none" },
  waiting: { status: "needsYou", label: "prd.spec.waiting" },
  sent_back: { status: "working", label: "prd.spec.sentBack" },
  approved: { status: "passed", label: "prd.spec.approved" },
};

/** The lead's last words to the team or the user, cut to a card's length. */
export const leadLastWords = (state: ProjectState, leadId: string): string | undefined => {
  let last: { at: string; body: string } | undefined;
  for (const m of Object.values(state.messages)) {
    // From the lead's own id, or from "lead" (the role's address, §2.2).
    if (m.fromId !== leadId && m.fromId !== "lead") continue;
    if (last === undefined || m.at > last.at) last = m;
  }
  if (last === undefined) return undefined;
  const text = last.body.replace(/\s+/gu, " ").trim();
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
};

const TeamList = ({
  projectId,
  team,
  onPoint,
}: {
  projectId: string;
  team: readonly AgentView[];
  onPoint: (agentId: string | undefined) => void;
}) => {
  const t = useT();
  // Hover and keyboard focus each mark an agent; the pointer wins while it is over a row.
  const hovered = useRef<string | undefined>(undefined);
  const focused = useRef<string | undefined>(undefined);
  const point = (): void => {
    onPoint(hovered.current ?? focused.current);
  };
  if (team.length === 0) return <p className="text-sm text-text-muted">{t("panel.team.none")}</p>;
  return (
    <ul className="flex flex-col gap-1" data-testid="panel-team">
      {team.map((a) => (
        <li key={a.id}>
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-raised"
            onClick={() => {
              openAgent(projectId, a.id);
            }}
            onMouseEnter={() => {
              hovered.current = a.id;
              point();
            }}
            onMouseLeave={() => {
              hovered.current = undefined;
              point();
            }}
            onFocus={() => {
              focused.current = a.id;
              point();
            }}
            onBlur={() => {
              focused.current = undefined;
              point();
            }}
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{a.name}</span>
              <span className="truncate text-xs text-text-muted" lang="en">
                {a.role}
              </span>
            </span>
            <StatusBadge status={agentStatusShape(a) ?? "stopped"} label={t(agentStatusLabel(a))} />
          </button>
        </li>
      ))}
    </ul>
  );
};

const LeadCard = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const t = useT();
  const lead = Object.values(state.agents).find((a) => a.role === "lead" && a.status !== "stopped");
  if (lead === undefined) return <p className="text-sm text-text-muted">{t("panel.lead.none")}</p>;
  const words = leadLastWords(state, lead.id);
  const spec = SPEC[state.spec.current?.status ?? "none"];
  const milestones = Object.values(state.milestones);
  const done = milestones.filter((m) => m.status === "completed").length;
  const waiting = Object.values(state.actions).some(
    (a) => a.status === "open" && a.agentId === lead.id,
  );
  return (
    <div className="flex flex-col gap-2" data-testid="panel-lead">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="truncate text-sm font-medium hover:underline"
          onClick={() => {
            openAgent(projectId, lead.id);
          }}
        >
          {lead.name}
        </button>
        <StatusBadge
          status={agentStatusShape(lead) ?? "stopped"}
          label={t(agentStatusLabel(lead))}
        />
      </div>
      <p className="text-sm text-text-muted">{words ?? t("panel.lead.quiet")}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-text-muted">{t("panel.lead.spec")}</dt>
        <dd>
          <StatusBadge status={spec.status} label={t(spec.label)} />
        </dd>
        <dt className="text-text-muted">{t("panel.lead.plan")}</dt>
        <dd className="num">
          {milestones.length === 0
            ? t("hud.noPlan")
            : t("hud.milestoneValue", { done: String(done), total: String(milestones.length) })}
        </dd>
      </dl>
      {waiting ? (
        <Link
          href={projectPath(projectId, "inbox")}
          className="text-sm font-medium text-accent underline"
        >
          {t("panel.lead.waiting")}
        </Link>
      ) : null}
      <LeadChat projectId={projectId} leadName={lead.name} />
    </div>
  );
};

const QuickActions = ({ projectId, hasLead }: { projectId: string; hasLead: boolean }) => {
  const t = useT();
  const link =
    "inline-flex h-9 items-center rounded-sm border-2 border-border px-3 text-sm font-medium hover:bg-raised";
  return (
    <div className="flex flex-col gap-2" data-testid="panel-actions">
      <Link href={projectPath(projectId, "prd")} className={link}>
        {t("panel.actions.prd")}
      </Link>
      <Link href={projectPath(projectId, "inbox")} className={link}>
        {t("panel.actions.inbox")}
      </Link>
      {hasLead ? (
        <button
          type="button"
          className={link}
          onClick={() => {
            // To the chat in the lead's card (ADR 0089).
            const box = document.getElementById(`chat-${projectId}`);
            box?.scrollIntoView({ block: "nearest" });
            box?.focus();
          }}
        >
          {t("panel.actions.chat")}
        </button>
      ) : null}
      <RunToggle projectId={projectId} size="sm" />
      <Button
        size="sm"
        onClick={() => {
          openPalette();
        }}
      >
        {t("panel.actions.commands")}
      </Button>
    </div>
  );
};

export const SidePanel = ({
  projectId,
  state,
  onPoint,
}: {
  projectId: string;
  state: ProjectState;
  onPoint: (agentId: string | undefined) => void;
}) => {
  const t = useT();
  return (
    <aside
      aria-label={t("panel.label")}
      className="flex w-full shrink-0 flex-col gap-4 xl:w-72"
      data-testid="side-panel"
    >
      <DataPanel title={t("panel.team")}>
        <TeamList projectId={projectId} team={teamOrder(state)} onPoint={onPoint} />
      </DataPanel>
      <DataPanel title={t("panel.lead")}>
        <LeadCard projectId={projectId} state={state} />
      </DataPanel>
      <DataPanel title={t("panel.actions")}>
        <QuickActions
          projectId={projectId}
          hasLead={Object.values(state.agents).some(
            (a) => a.role === "lead" && a.status !== "stopped",
          )}
        />
      </DataPanel>
    </aside>
  );
};
