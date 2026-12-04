import { usePrefs } from "../app/prefs.js";
import { Kbd } from "../components/Kbd.js";
import { Link, projectPath, type Screen } from "../app/router.js";
import { DataPanel } from "../components/Panel.js";
import { screenLabel } from "../shell/Nav.js";

/**
 * A screen a later Phase 3 task builds (docs/plans/p3-04-shell.md): the shell stays, and the panel says
 * where to look meanwhile. Each task replaces its own panel; the office (the main screen) says more.
 */
export const Later = ({ projectId, screen }: { projectId: string; screen: Screen }) => {
  const { t, shortcuts } = usePrefs();
  return (
    <DataPanel title={t("later.title", { screen: t(screenLabel(screen)) })}>
      <div className="flex max-w-prose flex-col items-start gap-4" data-testid="later">
        <p className="text-sm text-text-muted">
          {t(screen === "office" ? "later.office" : "later.body")}
        </p>
        <Link
          href={projectPath(projectId, "home")}
          aria-keyshortcuts={screen === "office" && shortcuts ? "Tab" : undefined}
          className="inline-flex h-10 items-center gap-2 rounded-sm bg-accent px-4 text-sm font-medium text-on-accent shadow-[2px_2px_0_var(--shadow)]"
        >
          {t("later.toHome")}
          {screen === "office" && shortcuts ? <Kbd keys={t("key.tab")} hidden /> : null}
        </Link>
      </div>
    </DataPanel>
  );
};
