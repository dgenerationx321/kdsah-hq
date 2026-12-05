import { useEffect } from "react";
import type { LobbySummary, ProjectListItem, SetupStateView } from "@kdsah-hq/shared";
import { useFormat, useNow } from "../app/format.js";
import { useT } from "../app/prefs.js";
import { PrefsBar } from "../app/PrefsBar.js";
import { Link, navigate, projectPath } from "../app/router.js";
import { RunAllToggle, RunBadge, RunToggle } from "../app/run.js";
import { CommandButtons } from "../shell/CommandButtons.js";
import { usePageTitle } from "../app/title.js";
import { Meter } from "../components/Meter.js";
import { HudPanel } from "../components/Panel.js";
import { PixelIcon } from "../components/PixelIcon.js";
import { StatusGlyph } from "../components/StatusGlyph.js";
import { useHq, useHqState, useProjectStream } from "../data/react.js";
import { figures } from "../data/selectors.js";

/** The user chose to go back to the Lobby from the wizard in this tab: no redirect again. */
const leftSetup = (): boolean => {
  try {
    return sessionStorage.getItem("hq.setupLeft") === "1";
  } catch {
    return false;
  }
};

/** A project's figures: live from its stream once loaded, the list's line until then. */
const useFigures = (project: ProjectListItem): LobbySummary | undefined => {
  const now = useNow();
  const state = useHqState((s) => s.connections[project.id]?.state);
  return state === undefined ? project.lobby : figures(state, now);
};

/** One project's line: name (the link in), run state, needs-you, agents, cost, milestones, pause. */
const ProjectRow = ({ project }: { project: ProjectListItem }) => {
  const t = useT();
  const f = useFormat();
  useProjectStream(project.id);
  const line = useFigures(project);
  return (
    <li
      className="grid grid-cols-1 items-center gap-x-6 gap-y-3 border-b border-border py-4 last:border-b-0 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
      data-testid="lobby-row"
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <Link
          href={projectPath(project.id)}
          className="truncate text-md font-medium underline-offset-4 hover:underline"
        >
          {project.name}
        </Link>
        <span className="flex flex-wrap items-center gap-2" data-testid="run-state">
          <RunBadge projectId={project.id} />
          {line !== undefined && line.needsYou > 0 ? (
            <Link
              href={projectPath(project.id, "inbox")}
              aria-label={t("lobby.needsYouNamed", { name: project.name, n: line.needsYou })}
              className="inline-flex items-center gap-1.5 rounded-sm bg-accent px-2 py-0.5 text-xs font-medium text-on-accent"
            >
              <StatusGlyph status="needsYou" inherit />
              <span>
                {t("hud.needsYou")} <span className="num">{line.needsYou}</span>
              </span>
            </Link>
          ) : null}
        </span>
      </div>
      {line === undefined ? (
        <p className="text-xs text-text-muted md:col-span-2">{t("lobby.figuresMissing")}</p>
      ) : (
        <>
          <div className="flex flex-col gap-1 text-xs">
            <span className="inline-flex items-center gap-1.5">
              <PixelIcon name="agent" />
              <span className="num" data-testid="lobby-working">
                {t("lobby.working", { n: line.agentsWorking, total: line.agentsTotal })}
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5 text-text-muted">
              <PixelIcon name="coin" />
              <span className="num">
                {t("lobby.costToday", { cost: f.usd(line.costTodayUsd) })}
              </span>
            </span>
          </div>
          {line.milestones.total === 0 ? (
            <span className="text-xs text-text-muted">{t("lobby.noPlan")}</span>
          ) : (
            <Meter
              label={t("lobby.milestones")}
              ariaLabel={t("lobby.milestonesNamed", { name: project.name })}
              value={line.milestones.completed}
              max={line.milestones.total}
              valueText={t("lobby.milestonesValue", {
                done: line.milestones.completed,
                total: line.milestones.total,
              })}
            />
          )}
        </>
      )}
      <div className="justify-self-start md:justify-self-end">
        <RunToggle projectId={project.id} size="sm" name={project.name} />
      </div>
    </li>
  );
};

/** The Lobby (§1.4, §1.15): every project live, and the machine's agent usage. */
export const Lobby = () => {
  const t = useT();
  const hq = useHq();
  usePageTitle([t("hud.lobby"), t("app.name")]);
  const projects = useHqState((s) => s.projects);
  const machine = useHqState((s) => s.limits?.machine);
  const needsYou = useHqState((s) =>
    s.projects.reduce((sum, p) => {
      const actions = s.connections[p.id]?.state?.actions;
      const open =
        actions === undefined
          ? (p.lobby?.needsYou ?? 0)
          : Object.values(actions).filter((a) => a.status === "open").length;
      return sum + open;
    }, 0),
  );

  // A first run goes to the setup wizard (ADR 0064); a machine already set up stays here.
  useEffect(() => {
    const api = hq.api();
    if (api === undefined) return;
    let gone = false;
    api
      .get<SetupStateView>("/api/setup/state")
      .then((state) => {
        if (!gone && state.firstRun && !leftSetup()) navigate("/setup", { replace: true });
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [hq]);

  // A project added from another terminal shows up when the user comes back to this window.
  useEffect(() => {
    const refresh = (): void => void hq.refreshProjects();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
    };
  }, [hq]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-6 px-4 py-8">
      <HudPanel>
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="flex flex-col gap-2">
            <h1 data-page-heading tabIndex={-1}>
              {t("app.name")}
            </h1>
            <p className="text-sm text-text-muted">{t("app.tagline")}</p>
          </div>
          <div className="flex flex-wrap items-end gap-6">
            {needsYou > 0 ? (
              <span className="inline-flex items-center gap-2 rounded-sm bg-accent px-3 py-1.5 text-sm font-medium text-on-accent">
                <StatusGlyph status="needsYou" inherit />
                <span>{t("lobby.needsYouTotal")}</span>
                <span className="num" data-testid="lobby-needs-you">
                  {needsYou}
                </span>
              </span>
            ) : null}
            {machine === undefined ? null : (
              <div className="w-full sm:w-72" data-testid="machine">
                <Meter
                  label={t("lobby.machine")}
                  value={machine.runningAgents}
                  max={machine.maxAgents}
                  valueText={t("lobby.machineValue", {
                    n: machine.runningAgents,
                    max: machine.maxAgents,
                  })}
                  warnAt={1}
                />
              </div>
            )}
          </div>
        </div>
      </HudPanel>
      <div className="flex flex-wrap items-start justify-end gap-2">
        <Link
          href="/setup?new=1"
          className="inline-flex h-10 items-center gap-2 rounded-sm px-3 text-sm text-text underline-offset-4 hover:underline"
        >
          <PixelIcon name="flag" />
          <span>{t("setup.addProject")}</span>
        </Link>
        <Link
          href="/passkeys"
          className="inline-flex h-10 items-center gap-2 rounded-sm px-3 text-sm text-text underline-offset-4 hover:underline"
        >
          <PixelIcon name="key" />
          <span>{t("passkeys.title")}</span>
        </Link>
        {projects.length === 0 ? null : <RunAllToggle />}
        <CommandButtons />
      </div>
      <section
        aria-labelledby="lobby-projects"
        className="rounded-md border border-panel-edge bg-panel-bg px-4"
      >
        <h2 id="lobby-projects" className="pt-4 text-lg">
          {t("shell.projects")}
        </h2>
        {projects.length === 0 ? (
          <p className="py-4 text-sm text-text-muted">{t("shell.noProjects")}</p>
        ) : (
          <ul>
            {projects.map((project) => (
              <ProjectRow key={project.id} project={project} />
            ))}
          </ul>
        )}
      </section>
      <PrefsBar />
    </main>
  );
};
