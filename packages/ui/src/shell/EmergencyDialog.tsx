import { useEffect, useRef, useState } from "react";
import { openEmergency, useUi } from "../app/controls.js";
import { useNow } from "../app/format.js";
import { useT } from "../app/prefs.js";
import { Button } from "../components/Button.js";
import { Dialog, DialogClose } from "../components/Dialog.js";
import { Segmented } from "../components/Segmented.js";
import { StatusGlyph } from "../components/StatusGlyph.js";
import { ApiError } from "../data/api.js";
import { useHq, useHqState } from "../data/react.js";
import { figures, workingNow } from "../data/selectors.js";

type Scope = "project" | "all";

/** The daemon's answer (§2.3, ADR 0031): projects stopped, and those where an agent could not be. */
interface StopResult {
  stopped: string[];
  failed: string[];
}

/** What stops in this project: its running agents by name and role. */
const ProjectAgents = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const state = useHqState((s) => s.connections[projectId]?.state);
  const listed = useHqState((s) => s.projects.find((p) => p.id === projectId)?.lobby);
  if (state === undefined) {
    // No live data (loading, or the stream failed): never claim nothing runs during an emergency.
    return (
      <p className="text-sm">
        {listed === undefined
          ? t("emergency.unknown")
          : t("emergency.countOnly", { n: listed.agentsWorking })}
      </p>
    );
  }
  const working = workingNow(state);
  if (working.length === 0) {
    return <p className="text-sm">{t("emergency.none")}</p>;
  }
  return (
    <ul className="flex max-h-52 flex-col gap-1.5 overflow-y-auto text-sm" data-testid="stops">
      {working.map(({ agent }) => (
        <li key={agent.id} className="flex items-center gap-2">
          <StatusGlyph status="working" />
          <span className="font-medium">{agent.name}</span>
          <span className="text-xs text-text-muted">{agent.role}</span>
        </li>
      ))}
    </ul>
  );
};

/** What stops everywhere: each project with its running agents. */
const AllProjects = () => {
  const t = useT();
  const now = useNow();
  const projects = useHqState((s) => s.projects);
  const connections = useHqState((s) => s.connections);
  return (
    <ul className="flex max-h-52 flex-col gap-1.5 overflow-y-auto text-sm" data-testid="stops">
      {projects.map((p) => {
        const state = connections[p.id]?.state;
        const running =
          state === undefined ? p.lobby?.agentsWorking : figures(state, now).agentsWorking;
        return (
          <li key={p.id} className="flex items-center gap-2">
            <StatusGlyph status={running === 0 ? "waiting" : "working"} />
            <span>
              {running === undefined
                ? t("emergency.projectUnknown", { name: p.name })
                : t("emergency.projectLine", { name: p.name, n: running })}
            </span>
          </li>
        );
      })}
    </ul>
  );
};

/**
 * Emergency stop (§1.12, §1.15): `Shift`+`Esc` or its button opens this confirmation, which names what
 * stops. Inside a project it stops that project unless "every project" is chosen; in the Lobby, every
 * project. Cancel has the focus, so a stray Enter stops nothing.
 */
export const EmergencyDialog = ({ projectId }: { projectId?: string }) => {
  const t = useT();
  const hq = useHq();
  const open = useUi((s) => s.emergency);
  const project = useHqState((s) => s.projects.find((p) => p.id === projectId));
  const [scope, setScope] = useState<Scope>("project");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  const effective: Scope = project === undefined ? "all" : scope;

  useEffect(() => {
    if (!open) return;
    setScope("project");
    setError(undefined);
    // Fresh figures for the projects this page does not follow.
    void hq.refreshProjects();
  }, [open, hq]);

  const stop = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) {
      setError(t("app.noToken"));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.send<StopResult>(
        "POST",
        effective === "all" || project === undefined
          ? "/api/emergency-stop"
          : `/api/projects/${encodeURIComponent(project.id)}/emergency-stop`,
      );
      if (result.failed.length > 0) {
        const names = result.failed.map(
          (id) => hq.store.getState().projects.find((p) => p.id === id)?.name ?? id,
        );
        setError(t("emergency.failed", { names: names.join(", ") }));
      } else {
        openEmergency(false);
      }
      void hq.refreshProjects();
    } catch (e) {
      setError(
        e instanceof ApiError
          ? [e.message, e.fix].filter((x) => x !== undefined).join(" ")
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={openEmergency}
      initialFocus={cancel}
      title={
        effective === "all" || project === undefined
          ? t("emergency.titleAll")
          : t("emergency.titleProject", { name: project.name })
      }
      description={
        effective === "all" || project === undefined
          ? t("emergency.bodyAll")
          : t("emergency.bodyProject", { name: project.name })
      }
      body={
        <div className="flex flex-col gap-3">
          {project === undefined ? null : (
            <Segmented<Scope>
              label={t("emergency.scope")}
              value={scope}
              onChange={setScope}
              options={[
                { value: "project", label: t("emergency.scope.project") },
                { value: "all", label: t("emergency.scope.all") },
              ]}
            />
          )}
          {effective === "all" || project === undefined ? (
            <AllProjects />
          ) : (
            <ProjectAgents projectId={project.id} />
          )}
          {error === undefined ? null : (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
        </div>
      }
    >
      <DialogClose asChild>
        <Button ref={cancel}>{t("action.cancel")}</Button>
      </DialogClose>
      <Button variant="danger" disabled={busy} aria-busy={busy} onClick={() => void stop()}>
        {t("emergency.confirm")}
      </Button>
    </Dialog>
  );
};
