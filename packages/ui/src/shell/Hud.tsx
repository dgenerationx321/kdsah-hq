import { lazy, Suspense, type ReactNode } from "react";
import { useFormat, useNow } from "../app/format.js";
import { usePrefs, useT } from "../app/prefs.js";
import { Link, projectPath, type Screen } from "../app/router.js";
import { RunBadge, RunToggle } from "../app/run.js";
import { openItemIds, useAttention } from "../components/attention.js";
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
  const attention = useAttention(projectId, openItemIds(state.actions));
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
        data-attention={attention ? "on" : undefined}
        className={[
          attention ? "attention" : "",
          "inline-flex items-center gap-2 rounded-sm px-3 py-1.5 text-sm font-medium",
          line.needsYou > 0
            ? "bg-accent text-on-accent shadow-[2px_2px_0_var(--shadow)]"
            : "border border-border text-text-muted",
        ].join(" ")}
      >
        <PixelIcon name="bell" size={14} />
        <StatusGlyph status="needsYou" inherit />
        <span>{t("hud.needsYou")}</span>
        <span className="num">{line.needsYou}</span>
      </Link>
    </div>
  );
};

/** The project menu loads after first paint (its menu code is outside the first-load budget, §1.16). */
const ProjectSwitcher = lazy(() =>
  import("./ProjectSwitcher.js").then((m) => ({ default: m.ProjectSwitcher })),
);

/**
 * The top bar (§1.15 HUD, the redesign R2): on every project screen, above the screens and the office.
 * Where you are (the project, which opens a menu of every project), whether it runs and is live, the
 * figures (milestone, agents, cost today, Needs you) and the commands (pause, commands, emergency stop).
 * The office no longer has it floating over the canvas: the office gets the whole stage.
 */
export const Hud = ({
  projectId,
  name,
  screen = "office",
}: {
  projectId: string;
  name: string;
  screen?: Screen;
}) => {
  const t = useT();
  const state = useHqState((s) => s.connections[projectId]?.state);
  return (
    <header aria-label={t("hud.label")} data-testid="top-bar">
      <HudPanel>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-sm px-1 text-xs text-text-muted hover:text-text"
            >
              <PixelIcon name="back" />
              {t("hud.lobby")}
            </Link>
            <Suspense
              fallback={
                // The same size as the loaded switcher (the h1 and a 28 px button), so nothing shifts.
                <div className="flex min-w-0 items-center gap-1">
                  <h1 className="truncate px-1 text-xl">{name}</h1>
                  <span className="h-7 w-7" aria-hidden="true" />
                </div>
              }
            >
              <ProjectSwitcher projectId={projectId} name={name} screen={screen} />
            </Suspense>
            <span data-testid="run-state">
              <RunBadge projectId={projectId} />
            </span>
            <ConnectionBadge projectId={projectId} />
          </div>
          <div className="flex flex-wrap items-start gap-2">
            <RunToggle projectId={projectId} all />
            <CommandButtons />
          </div>
          {state === undefined ? null : (
            <div className="basis-full">
              <Figures projectId={projectId} state={state} />
            </div>
          )}
        </div>
      </HudPanel>
    </header>
  );
};
