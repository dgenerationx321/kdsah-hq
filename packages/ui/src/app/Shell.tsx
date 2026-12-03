import type { ProjectListItem } from "@kdsah-hq/shared";
import { DataPanel, HudPanel } from "../components/Panel.js";
import { StatusBadge, type Status } from "../components/StatusGlyph.js";
import { useHqState, useProjectStream } from "../data/react.js";
import type { ProjectConnection } from "../data/store.js";
import type { MessageKey } from "../i18n/en.js";
import { useT } from "./prefs.js";
import { PrefsBar } from "./PrefsBar.js";

const CONNECTION: Record<ProjectConnection["status"], { status: Status; label: MessageKey }> = {
  loading: { status: "waiting", label: "conn.loading" },
  connecting: { status: "waiting", label: "conn.connecting" },
  open: { status: "passed", label: "conn.open" },
  reconnecting: { status: "paused", label: "conn.reconnecting" },
  closed: { status: "stopped", label: "conn.closed" },
  unauthorized: { status: "failed", label: "conn.unauthorized" },
  error: { status: "failed", label: "conn.error" },
};

/** One project: its live connection and a figure read from its projections (until the Lobby, P3-04). */
const ProjectLine = ({ project }: { project: ProjectListItem }) => {
  const t = useT();
  useProjectStream(project.id);
  const connection = useHqState((s) => s.connections[project.id]);
  const parallel = connection?.state?.settings.current?.settings.limits.maxParallel;
  const agents = Object.values(connection?.state?.agents ?? {}).filter(
    (a) => a.status !== "stopped",
  ).length;
  const shown = CONNECTION[connection?.status ?? "loading"];
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-b-0">
      <div className="flex flex-col">
        <span className="font-medium">{project.name}</span>
        <span className="text-xs text-text-muted" data-testid="project-figures">
          {[
            t("shell.agents", { n: agents }),
            parallel === undefined ? undefined : t("shell.parallel", { n: parallel }),
          ]
            .filter((x) => x !== undefined)
            .join(", ")}
        </span>
        {connection?.error === undefined ? null : (
          <span className="text-xs text-danger">{connection.error.message}</span>
        )}
      </div>
      <span data-testid="connection">
        <StatusBadge status={shown.status} label={t(shown.label)} />
      </span>
    </li>
  );
};

/** The served page until the screens land (P3-04): the projects, live, and the preferences. */
export const Shell = () => {
  const t = useT();
  const auth = useHqState((s) => s.auth);
  const projects = useHqState((s) => s.projects);
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-8 px-4 py-12">
      <HudPanel>
        <div className="flex flex-col gap-3">
          <h1>{t("app.name")}</h1>
          <p className="text-md text-text-muted">{t("app.tagline")}</p>
        </div>
      </HudPanel>
      {auth === "missing" || auth === "unreachable" ? (
        <p role="alert" className="max-w-prose text-sm">
          {t(auth === "missing" ? "app.noToken" : "app.unreachable")}
        </p>
      ) : auth === "checking" ? (
        <p className="text-sm text-text-muted">{t("app.loading")}</p>
      ) : (
        <DataPanel title={t("shell.projects")}>
          {projects.length === 0 ? (
            <p className="text-sm text-text-muted">{t("shell.noProjects")}</p>
          ) : (
            <ul>
              {projects.map((project) => (
                <ProjectLine key={project.id} project={project} />
              ))}
            </ul>
          )}
        </DataPanel>
      )}
      <PrefsBar />
    </main>
  );
};
