import { useCallback, useEffect, useRef, useState } from "react";
import type { MachineSettingsView, SettingsView } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../app/errors.js";
import { ErrorNote } from "../app/passkey.js";
import { usePrefs } from "../app/prefs.js";
import { PrefsBar } from "../app/PrefsBar.js";
import { Button } from "../components/Button.js";
import { DataPanel } from "../components/Panel.js";
import { Switch } from "../components/Switch.js";
import { useHq, useHqState } from "../data/react.js";
import { MachineForm } from "./settings/MachineForm.js";
import { PasskeyWindowForm } from "./settings/PasskeyWindowForm.js";
import { TelegramSection } from "./settings/TelegramSection.js";
import { NetworkSection } from "./settings/NetworkSection.js";
import { ProjectForm } from "./settings/ProjectForm.js";

/** Whether two reads show the same settings and the same files. */
const same = (a: SettingsView, b: SettingsView): boolean =>
  JSON.stringify([a.settings, a.fileDiffers, a.file]) ===
  JSON.stringify([b.settings, b.fileDiffers, b.file]);

/**
 * The Settings screen (§1.15): this project's settings (ADR 0043), this machine's (ADR 0056) and this
 * browser's, with the project's network (allowlists, grants, requests, blocked requests; ADR 0057).
 */
export const Settings = ({ projectId }: { projectId: string }) => {
  const { t, sounds, setSounds } = usePrefs();
  const hq = useHq();
  const [project, setProject] = useState<SettingsView>();
  const [machine, setMachine] = useState<MachineSettingsView>();
  /** Newer settings read while the form held edits or was saving: offered, never forced on it. */
  const [incoming, setIncoming] = useState<SettingsView>();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<ErrorText>();
  // Read again whenever the project's settings change in the event stream (another tab, a CLI).
  const current = useHqState((s) => s.connections[projectId]?.state?.settings.current);
  const activity = useRef({ dirty: false, busy: false });
  const onActivity = useCallback((a: { dirty: boolean; busy: boolean }) => {
    activity.current = a;
  }, []);
  const tRef = useRef(t);
  tRef.current = t;
  const shownRef = useRef(project);
  shownRef.current = project;

  const load = useCallback(async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) {
      setError({ lead: tRef.current("app.noToken") });
      return;
    }
    try {
      const [p, m] = await Promise.all([
        api.settings(projectId),
        api.get<MachineSettingsView>("/api/settings"),
      ]);
      const shown = shownRef.current;
      if (shown !== undefined && !same(shown, p)) {
        if (activity.current.dirty || activity.current.busy) {
          setIncoming(p);
        } else {
          // Changed elsewhere: "Saved." was about the settings now replaced.
          setSaved(false);
          setProject(p);
        }
      } else {
        setProject(p);
      }
      setMachine(m);
      setError(undefined);
    } catch (e) {
      setError(errorText(tRef.current, e));
    }
  }, [hq, projectId]);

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
        <>
          {incoming === undefined ? null : (
            <div
              className="flex flex-wrap items-center gap-3 border-2 border-accent p-3 text-sm"
              role="status"
              data-testid="changed-elsewhere"
            >
              <p>{t("settings.elsewhere")}</p>
              <Button
                onClick={() => {
                  setProject(incoming);
                  setIncoming(undefined);
                  setSaved(false);
                }}
              >
                {t("settings.elsewhere.load")}
              </Button>
            </div>
          )}
          <ProjectForm
            key={JSON.stringify([project.settings, project.fileDiffers])}
            projectId={projectId}
            view={{ ...project, settings: project.settings }}
            saved={saved}
            onSaved={(view) => {
              setSaved(true);
              setProject(view);
              // What arrived meanwhile was this very save.
              setIncoming((i) => (i !== undefined && same(i, view) ? undefined : i));
            }}
            onActivity={onActivity}
          />
        </>
      )}
      <NetworkSection projectId={projectId} />
      <TelegramSection />
      {machine === undefined ? null : (
        // Not keyed: after its own save the form already shows what was saved; only the CLI changes
        // this file elsewhere, and the sandbox choice is read from the view itself.
        <MachineForm view={machine} onSaved={setMachine} />
      )}
      <PasskeyWindowForm />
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
