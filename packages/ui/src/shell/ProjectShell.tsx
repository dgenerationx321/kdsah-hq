import { lazy, Suspense, useState } from "react";
import { useUi } from "../app/controls.js";
import { useT } from "../app/prefs.js";
import { PrefsBar } from "../app/PrefsBar.js";
import { usePageTitle } from "../app/title.js";
import type { Screen } from "../app/router.js";
import { Button } from "../components/Button.js";
import { ChunkBoundary } from "../components/ChunkBoundary.js";
import { ChunkFailed } from "./ChunkFailed.js";
import { useHq, useHqState, useProjectStream } from "../data/react.js";
import { Home } from "../screens/Home.js";
import { NotFound } from "../screens/NotFound.js";
import { Hud } from "./Hud.js";
import { Nav, screenLabel } from "./Nav.js";

/** Screens past Home load as their own chunks, so the first load stays small (§1.16). */
const Inbox = lazy(() => import("../screens/Inbox.js").then((m) => ({ default: m.Inbox })));
const Prd = lazy(() => import("../screens/Prd.js").then((m) => ({ default: m.Prd })));
const Plan = lazy(() => import("../screens/Plan.js").then((m) => ({ default: m.Plan })));
const Team = lazy(() => import("../screens/Team.js").then((m) => ({ default: m.Team })));
const Office = lazy(() => import("../screens/Office.js").then((m) => ({ default: m.Office })));
const Cost = lazy(() => import("../screens/Cost.js").then((m) => ({ default: m.Cost })));
const Settings = lazy(() =>
  import("../screens/Settings.js").then((m) => ({ default: m.Settings })),
);
const Timeline = lazy(() =>
  import("../screens/Timeline.js").then((m) => ({ default: m.Timeline })),
);
const Prs = lazy(() => import("../screens/Prs.js").then((m) => ({ default: m.Prs })));
const AgentDrawer = lazy(() =>
  import("./AgentDrawer.js").then((m) => ({ default: m.AgentDrawer })),
);

/** The agent drawer, loaded the first time one opens (its own chunk, like the screens). */
const Drawer = ({ projectId }: { projectId: string }) => {
  const open = useUi((s) => s.drawer?.projectId === projectId);
  const [loaded, setLoaded] = useState(false);
  if (open && !loaded) setLoaded(true);
  return loaded ? (
    <ChunkBoundary fallback={(reload) => <ChunkFailed reload={reload} />}>
      <Suspense fallback={null}>
        <AgentDrawer projectId={projectId} />
      </Suspense>
    </ChunkBoundary>
  ) : null;
};

/** The screen itself; the office is the main one. */
const ScreenBody = ({
  projectId,
  screen,
  name,
}: {
  projectId: string;
  screen: Screen;
  name: string;
}) =>
  screen === "home" ? (
    <Home projectId={projectId} />
  ) : screen === "inbox" ? (
    <Inbox projectId={projectId} />
  ) : screen === "plan" ? (
    <Plan projectId={projectId} />
  ) : screen === "team" ? (
    <Team projectId={projectId} />
  ) : screen === "cost" ? (
    <Cost projectId={projectId} />
  ) : screen === "settings" ? (
    <Settings projectId={projectId} />
  ) : screen === "timeline" ? (
    <Timeline key={projectId} projectId={projectId} />
  ) : screen === "prs" ? (
    <Prs projectId={projectId} />
  ) : screen === "prd" ? (
    <Prd projectId={projectId} />
  ) : (
    <Office key={projectId} projectId={projectId} name={name} />
  );

/** One project (§1.15): the top HUD, navigation to every screen, and the screen. */
export const ProjectShell = ({ projectId, screen }: { projectId: string; screen: Screen }) => {
  const t = useT();
  const hq = useHq();
  const project = useHqState((s) => s.projects.find((p) => p.id === projectId));
  const error = useHqState((s) => s.connections[projectId]?.error);
  useProjectStream(project === undefined ? undefined : projectId);

  usePageTitle(
    project === undefined
      ? [t("notFound.title"), t("app.name")]
      : [t(screenLabel(screen)), project.name, t("app.name")],
  );

  if (project === undefined) return <NotFound project />;
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-6">
      {/* On the office the HUD floats over the canvas (P3-11, ADR 0061); the Office screen places it. */}
      {screen === "office" ? null : <Hud projectId={projectId} name={project.name} />}
      <div className="flex flex-col gap-6 md:flex-row">
        <Nav projectId={projectId} current={screen} />
        <main className="flex min-w-0 flex-1 flex-col gap-4">
          <h2 className="text-lg" data-page-heading tabIndex={-1}>
            {t(screenLabel(screen))}
          </h2>
          {error === undefined ? null : (
            <div role="alert" className="flex flex-col items-start text-sm text-danger">
              {error.message}
              {error.fix === undefined ? null : (
                <span className="block text-text-muted">{error.fix}</span>
              )}
              <Button size="sm" className="mt-2" onClick={() => void hq.openProject(projectId)}>
                {t("conn.retry")}
              </Button>
            </div>
          )}
          <ChunkBoundary key={screen} fallback={(reload) => <ChunkFailed reload={reload} />}>
            <Suspense
              fallback={
                screen === "office" ? (
                  // The dashboard paints first while the office loads (§1.16).
                  <div className="flex flex-col gap-4">
                    <Hud projectId={projectId} name={project.name} />
                    <Home projectId={projectId} />
                  </div>
                ) : (
                  <p className="text-sm text-text-muted">{t("app.loadingScreen")}</p>
                )
              }
            >
              <ScreenBody projectId={projectId} screen={screen} name={project.name} />
            </Suspense>
          </ChunkBoundary>
        </main>
      </div>
      {/* Settings shows these in its own "This browser" section. */}
      {screen === "settings" ? null : <PrefsBar />}
      <Drawer projectId={projectId} />
    </div>
  );
};
