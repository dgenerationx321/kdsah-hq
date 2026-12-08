import type { ReactNode } from "react";
import { useFormat, useNow } from "../app/format.js";
import { usePrefs, useT } from "../app/prefs.js";
import { Link, projectPath } from "../app/router.js";
import { RunBadge, RunToggle } from "../app/run.js";
import { useAttention } from "../components/attention.js";
import { Meter } from "../components/Meter.js";
import { HudPanel } from "../components/Panel.js";
import { PixelIcon, type PixelIconName } from "../components/PixelIcon.js";
import { StatusGlyph } from "../components/StatusGlyph.js";
import { useHqState } from "../data/react.js";
import { dailyBudget, figures, type ProjectState } from "../data/selectors.js";
import { CommandButtons } from "./CommandButtons.js";
import { ConnectionBadge } from "./Connection.js";

/** One HUD readout: a pixel icon, a small label and the figure in mono (an RTS resource counter). */
const Stat = ({
  icon,
  label,
  children,
  testId,
}: {
  icon: PixelIconName;
  label: string;
  children: ReactNode;
  testId: string;
}) => (
  <div className="flex min-w-0 items-center gap-2">
    <span className="text-text-muted">
      <PixelIcon name={icon} size={16} />
    </span>
    <div className="flex min-w-0 flex-col leading-tight">
      <span className="text-xs text-text-muted">{label}</span>
      <span className="num text-sm" data-testid={testId}>
        {children}
      </span>
    </div>
  </div>
);

const Figures = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const { t, shortcuts } = usePrefs();
  const f = useFormat();
  const now = useNow();
  const line = figures(state, now);
  const attention = useAttention(line.needsYou);
  const budget = dailyBudget(state);
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
      <div className="w-44">
        {line.milestones.total === 0 ? (
          <Stat icon="flag" label={t("hud.milestone")} testId="hud-milestone">
            {t("hud.noPlan")}
          </Stat>
        ) : (
          <Meter
            label={t("hud.milestone")}
            value={line.milestones.completed}
            max={line.milestones.total}
            valueText={t("hud.milestoneValue", {
              done: line.milestones.completed,
              total: line.milestones.total,
            })}
          />
        )}
      </div>
      <Stat icon="agent" label={t("hud.agents")} testId="hud-agents">
        {t("hud.agentsValue", { n: line.agentsWorking, total: line.agentsTotal })}
      </Stat>
      {budget === undefined ? (
        <Stat icon="coin" label={t("hud.cost")} testId="hud-cost">
          {f.usd(line.costTodayUsd)}
        </Stat>
      ) : (
        <div className="w-44">
          {/* The budget warning (§1.14) turns the meter danger-coloured at 80 %. */}
          <Meter
            label={t("hud.cost")}
            value={line.costTodayUsd}
            max={budget}
            warnAt={0.8}
            valueText={t("hud.costBudget", {
              cost: f.usd(line.costTodayUsd),
              budget: f.usd(budget),
            })}
          />
        </div>
      )}
      <Link
        href={projectPath(projectId, "inbox")}
        data-testid="hud-needs-you"
        aria-keyshortcuts={shortcuts ? "N" : undefined}
        data-attention={attention["data-attention"]}
        onAnimationEnd={attention.onAnimationEnd}
        className={[
          attention.className,
          "inline-flex items-center gap-2 rounded-sm px-3 py-1.5 text-sm font-medium",
          line.needsYou > 0
            ? "bg-accent text-on-accent shadow-[2px_2px_0_var(--shadow)]"
            : "border border-border text-text-muted",
        ].join(" ")}
      >
        <StatusGlyph status="needsYou" inherit />
        <span>{t("hud.needsYou")}</span>
        <span className="num">{line.needsYou}</span>
      </Link>
    </div>
  );
};

/** The top HUD (§1.15): where you are, milestone progress, agents working, cost today, Needs you. */
export const Hud = ({ projectId, name }: { projectId: string; name: string }) => {
  const t = useT();
  const state = useHqState((s) => s.connections[projectId]?.state);
  return (
    <header aria-label={t("hud.label")}>
      <HudPanel>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 rounded-sm px-1 text-xs text-text-muted hover:text-text"
              >
                <PixelIcon name="back" />
                {t("hud.lobby")}
              </Link>
              <h1 className="truncate text-xl">{name}</h1>
              <span data-testid="run-state">
                <RunBadge projectId={projectId} />
              </span>
              <ConnectionBadge projectId={projectId} />
            </div>
            <div className="flex flex-wrap items-start gap-2">
              <RunToggle projectId={projectId} all />
              <CommandButtons />
            </div>
          </div>
          {state === undefined ? null : <Figures projectId={projectId} state={state} />}
        </div>
      </HudPanel>
    </header>
  );
};
