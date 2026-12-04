import { useCallback, useEffect, useState } from "react";
import type { MachineSettingsView, SettingsView } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../app/errors.js";
import { ErrorNote } from "../app/passkey.js";
import { usePrefs } from "../app/prefs.js";
import { PrefsBar } from "../app/PrefsBar.js";
import { DataPanel } from "../components/Panel.js";
import { Switch } from "../components/Switch.js";
import { useHq, useHqState } from "../data/react.js";
import { MachineForm } from "./settings/MachineForm.js";
import { ProjectForm } from "./settings/ProjectForm.js";

/**
 * The Settings screen (§1.15): this project's settings (ADR 0043), this machine's (ADR 0056) and this
 * browser's. Network allowlists, grants and blocked requests follow in their own section (P3-09 C).
 */
export const Settings = ({ projectId }: { projectId: string }) => {
  const { t, sounds, setSounds } = usePrefs();
  const hq = useHq();
  const [project, setProject] = useState<SettingsView>();
  const [machine, setMachine] = useState<MachineSettingsView>();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<ErrorText>();
  // Read again whenever the project's settings change in the event stream (another tab, a CLI).
  const current = useHqState((s) => s.connections[projectId]?.state?.settings.current);

  const load = useCallback(async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    try {
      const [p, m] = await Promise.all([
        api.settings(projectId),
        api.get<MachineSettingsView>("/api/settings"),
      ]);
      setProject(p);
      setMachine(m);
      setError(undefined);
    } catch (e) {
      setError(errorText(t, e));
    }
  }, [hq, projectId, t]);

  useEffect(() => {
    void load();
  }, [load, current]);

  return (
    <div className="flex flex-col gap-4">
      {error === undefined ? null : <ErrorNote error={error} alert />}
      {project === undefined ? (
        error === undefined ? (
          <p className="text-sm text-text-muted">{t("app.loadingProject")}</p>
        ) : null
      ) : project.settings === null ? (
        <DataPanel title={t("settings.project")}>
          <p className="text-sm text-text-muted">
            {t("settings.none")}{" "}
            {"error" in project.file ? <span lang="en">{project.file.error}</span> : null}
          </p>
        </DataPanel>
      ) : (
        <ProjectForm
          key={JSON.stringify([project.settings, project.fileDiffers])}
          projectId={projectId}
          view={{ ...project, settings: project.settings }}
          saved={saved}
          onSaved={(view) => {
            setSaved(true);
            setProject(view);
          }}
        />
      )}
      {machine === undefined ? null : (
        // Not keyed: after its own save the form already shows what was saved; only the CLI changes
        // this file elsewhere, and the sandbox choice is read from the view itself.
        <MachineForm view={machine} onSaved={setMachine} />
      )}
      <DataPanel title={t("settings.browser")}>
        <div className="flex flex-col gap-3">
          <p className="max-w-prose text-xs text-text-muted">{t("settings.browser.body")}</p>
          <PrefsBar />
          <Switch label={t("settings.sounds")} checked={sounds} onChange={setSounds} />
        </div>
      </DataPanel>
    </div>
  );
};
