import { useEffect } from "react";
import { useT } from "../app/prefs.js";
import { PrefsBar } from "../app/PrefsBar.js";
import type { Screen } from "../app/router.js";
import { useHqState, useProjectStream } from "../data/react.js";
import { Home } from "../screens/Home.js";
import { Later } from "../screens/Later.js";
import { NotFound } from "../screens/NotFound.js";
import { Hud } from "./Hud.js";
import { Nav, screenLabel } from "./Nav.js";

/** The screen itself; screens later tasks build show where to look meanwhile. */
const ScreenBody = ({ projectId, screen }: { projectId: string; screen: Screen }) =>
  screen === "home" ? (
    <Home projectId={projectId} />
  ) : (
    <Later projectId={projectId} screen={screen} />
  );

/** One project (§1.15): the top HUD, navigation to every screen, and the screen. */
export const ProjectShell = ({ projectId, screen }: { projectId: string; screen: Screen }) => {
  const t = useT();
  const project = useHqState((s) => s.projects.find((p) => p.id === projectId));
  const error = useHqState((s) => s.connections[projectId]?.error);
  useProjectStream(project === undefined ? undefined : projectId);

  useEffect(() => {
    if (project !== undefined) {
      document.title = `${t(screenLabel(screen))} · ${project.name} · ${t("app.name")}`;
    }
  }, [project, screen, t]);

  if (project === undefined) return <NotFound project />;
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-6">
      <Hud projectId={projectId} name={project.name} />
      <div className="flex flex-col gap-6 md:flex-row">
        <Nav projectId={projectId} current={screen} />
        <main className="flex min-w-0 flex-1 flex-col gap-4">
          <h2 className="text-lg">{t(screenLabel(screen))}</h2>
          {error === undefined ? null : (
            <p role="alert" className="text-sm text-danger">
              {error.message}
              {error.fix === undefined ? null : (
                <span className="block text-text-muted">{error.fix}</span>
              )}
            </p>
          )}
          <ScreenBody projectId={projectId} screen={screen} />
        </main>
      </div>
      <PrefsBar />
    </div>
  );
};
