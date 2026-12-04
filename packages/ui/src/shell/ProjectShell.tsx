import { useT } from "../app/prefs.js";
import { PrefsBar } from "../app/PrefsBar.js";
import { usePageTitle } from "../app/title.js";
import type { Screen } from "../app/router.js";
import { Button } from "../components/Button.js";
import { useHq, useHqState, useProjectStream } from "../data/react.js";
import { Home } from "../screens/Home.js";
import { Inbox } from "../screens/Inbox.js";
import { Prd } from "../screens/Prd.js";
import { Later } from "../screens/Later.js";
import { NotFound } from "../screens/NotFound.js";
import { Hud } from "./Hud.js";
import { Nav, screenLabel } from "./Nav.js";

/** The screen itself; screens later tasks build show where to look meanwhile. */
const ScreenBody = ({ projectId, screen }: { projectId: string; screen: Screen }) =>
  screen === "home" ? (
    <Home projectId={projectId} />
  ) : screen === "inbox" ? (
    <Inbox projectId={projectId} />
  ) : screen === "prd" ? (
    <Prd projectId={projectId} />
  ) : (
    <Later projectId={projectId} screen={screen} />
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
      <Hud projectId={projectId} name={project.name} />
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
          <ScreenBody projectId={projectId} screen={screen} />
        </main>
      </div>
      <PrefsBar />
    </div>
  );
};
