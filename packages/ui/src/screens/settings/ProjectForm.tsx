import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { wideningReasons } from "@kdsah-hq/core";
import type { ProjectSettings, SettingsView } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { ErrorNote, PasskeyStatus, usePasskeyAction } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { Field } from "../../components/Field.js";
import { DataPanel } from "../../components/Panel.js";
import { Segmented } from "../../components/Segmented.js";
import { Switch } from "../../components/Switch.js";
import { TextArea } from "../../components/TextArea.js";
import type { Api } from "../../data/api.js";
import { useHq } from "../../data/react.js";
import type { MessageKey } from "../../i18n/en.js";
import { fromDraft, toDraft, wideningText, type Draft, type DraftErrors } from "./model.js";

const PRESET_BODY: Record<Draft["preset"], MessageKey> = {
  strict: "settings.preset.strictBody",
  balanced: "settings.preset.balancedBody",
  open: "settings.preset.openBody",
};

const path = (projectId: string): string =>
  `/api/projects/${encodeURIComponent(projectId)}/settings`;

/** The reasons a change needs the passkey, in the reader's words. */
const Widening = ({ from, to }: { from: ProjectSettings; to: ProjectSettings }) => {
  const t = useT();
  const reasons = wideningReasons(from, to);
  if (reasons.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="widening">
      <p className="font-medium">{t("settings.widen.title")}</p>
      <ul className="list-disc pl-5 text-text-muted">
        {reasons.map((r) => {
          const { key, vars, labels } = wideningText(r);
          const named = Object.fromEntries(
            Object.entries(labels ?? {}).map(([name, label]) => [name, t(label)]),
          );
          return <li key={r.kind}>{t(key, { ...vars, ...named })}</li>;
        })}
      </ul>
    </div>
  );
};

/**
 * The project's settings (§1.14, §1.9, §1.7; ADR 0043): mode, limits, budgets, Autopilot's limits and
 * the network preset and list. A change that narrows applies at once; one that widens is confirmed with
 * the passkey, bound to exactly that change.
 */
export const ProjectForm = ({
  projectId,
  view,
  saved,
  onSaved,
  onActivity,
}: {
  projectId: string;
  /** The parent remounts the form (by key) when the settings change, so the form starts from them. */
  view: SettingsView & { settings: ProjectSettings };
  /** The last change was saved here (shown until the form is edited). */
  saved: boolean;
  onSaved: (view: SettingsView) => void;
  /** Told whether the form holds unsaved edits or is saving, so new settings never replace it then. */
  onActivity: (activity: { dirty: boolean; busy: boolean }) => void;
}) => {
  const t = useT();
  const hq = useHq();
  const passkey = usePasskeyAction();
  const [draft, setDraft] = useState<Draft>(() => toDraft(view.settings));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [error, setError] = useState<ErrorText>();
  const [busy, setBusy] = useState(false);
  // Bumped on a refused save: focus then moves to the first field to fix (its error is read with it).
  const [refused, setRefused] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const base = view.settings;

  const parsed = fromDraft(draft);
  const next = parsed.errors === undefined ? parsed.settings : undefined;
  const dirty = JSON.stringify(toDraft(base)) !== JSON.stringify(draft);

  const working = busy || passkey.busy;
  useEffect(() => {
    onActivity({ dirty, busy: working });
  }, [dirty, working, onActivity]);
  useEffect(() => {
    if (refused > 0) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]): void => {
    setDraft((d) => ({ ...d, [key]: value }));
  };

  /** Sends `settings` (with the passkey when it widens what HQ may do). */
  const send = async (
    settings: ProjectSettings,
    acceptFileHash?: string,
  ): Promise<SettingsView | undefined> => {
    const body = { settings, ...(acceptFileHash === undefined ? {} : { acceptFileHash }) };
    const put = (api: Api, extra: object = {}) =>
      api.send<SettingsView>("PUT", path(projectId), { ...body, ...extra });
    if (wideningReasons(base, settings).length > 0) {
      return passkey.run({ projectId, purpose: "settings", settings }, (api, approval) =>
        put(api, { approval }),
      );
    }
    const api = hq.api();
    if (api === undefined) {
      setError({ lead: t("app.noToken") });
      return undefined;
    }
    setBusy(true);
    try {
      return await put(api);
    } catch (e) {
      setError(errorText(t, e));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const save = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    setError(undefined);
    passkey.reset();
    if (parsed.errors !== undefined) {
      setErrors(parsed.errors);
      setRefused((n) => n + 1);
      return;
    }
    setErrors({});
    const answer = await send(parsed.settings);
    if (answer !== undefined) onSaved(answer);
  };

  const acceptFiles = async (): Promise<void> => {
    if (!("hash" in view.file)) return;
    setError(undefined);
    passkey.reset();
    const answer = await send(view.file.settings, view.file.hash);
    if (answer !== undefined) onSaved(answer);
  };

  const err = (key: keyof Draft): string | undefined => {
    const k = errors[key];
    return k === undefined ? undefined : t(k);
  };

  return (
    <DataPanel title={t("settings.project")}>
      {view.fileDiffers && "hash" in view.file ? (
        <div
          className="mb-4 flex flex-col gap-2 border-2 border-accent p-3 text-sm"
          data-testid="file-differs"
        >
          <p>{t("settings.files.differ")}</p>
          <Widening from={base} to={view.file.settings} />
          <div>
            <Button
              onClick={() => {
                void acceptFiles();
              }}
              disabled={working}
            >
              {t("settings.files.accept")}
            </Button>
          </div>
        </div>
      ) : null}
      {"error" in view.file ? (
        <p className="mb-4 text-sm text-text-muted">
          {t("settings.files.unreadable")} <span lang="en">{view.file.error}</span>
        </p>
      ) : null}
      <form
        ref={form}
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          void save(e);
        }}
        noValidate
        data-testid="project-settings"
      >
        <div className="flex flex-col gap-2">
          <Segmented<Draft["mode"]>
            label={t("settings.mode")}
            value={draft.mode}
            onChange={(v) => {
              set("mode", v);
            }}
            options={[
              { value: "copilot", label: t("settings.mode.copilot") },
              { value: "autopilot", label: t("settings.mode.autopilot") },
            ]}
          />
          <p className="max-w-prose text-xs text-text-muted">
            {t(
              draft.mode === "copilot"
                ? "settings.mode.copilotBody"
                : "settings.mode.autopilotBody",
            )}
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={t("settings.maxParallel")}
            inputMode="numeric"
            value={draft.maxParallel}
            onChange={(e) => {
              set("maxParallel", e.target.value);
            }}
            error={err("maxParallel")}
          />
          <Field
            label={t("settings.maxGateRounds")}
            hint={t("settings.maxGateRounds.hint")}
            inputMode="numeric"
            value={draft.maxGateRounds}
            onChange={(e) => {
              set("maxGateRounds", e.target.value);
            }}
            error={err("maxGateRounds")}
          />
          <Field
            label={t("settings.dailyBudget")}
            hint={t("settings.budget.hint")}
            inputMode="decimal"
            value={draft.dailyBudgetUsd}
            onChange={(e) => {
              set("dailyBudgetUsd", e.target.value);
            }}
            error={err("dailyBudgetUsd")}
          />
          <Field
            label={t("settings.projectBudget")}
            hint={t("settings.budget.hint")}
            inputMode="decimal"
            value={draft.projectBudgetUsd}
            onChange={(e) => {
              set("projectBudgetUsd", e.target.value);
            }}
            error={err("projectBudgetUsd")}
          />
        </div>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">{t("settings.autopilot")}</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("settings.maxAgents")}
              hint={t("settings.maxAgents.hint")}
              inputMode="numeric"
              value={draft.maxAgents}
              onChange={(e) => {
                set("maxAgents", e.target.value);
              }}
              error={err("maxAgents")}
            />
            <Field
              label={t("settings.roles")}
              hint={t("settings.roles.hint")}
              value={draft.roles}
              lang="en"
              onChange={(e) => {
                set("roles", e.target.value);
              }}
              error={err("roles")}
            />
          </div>
          <Switch
            label={t("settings.autoMerge")}
            checked={draft.autoMerge}
            onChange={(v) => {
              set("autoMerge", v);
            }}
          />
          <p className="max-w-prose text-xs text-text-muted">{t("settings.autoMerge.hint")}</p>
        </fieldset>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">{t("settings.network")}</legend>
          <Segmented<Draft["preset"]>
            label={t("settings.preset")}
            value={draft.preset}
            onChange={(v) => {
              set("preset", v);
            }}
            options={[
              { value: "strict", label: t("settings.preset.strict") },
              { value: "balanced", label: t("settings.preset.balanced") },
              { value: "open", label: t("settings.preset.open") },
            ]}
          />
          <p className="max-w-prose text-xs text-text-muted">{t(PRESET_BODY[draft.preset])}</p>
          <TextArea
            label={t("settings.domains")}
            hint={t("settings.domains.hint")}
            rows={4}
            lang="en"
            value={draft.domains}
            onChange={(e) => {
              set("domains", e.target.value);
            }}
            error={err("domains")}
          />
        </fieldset>
        {next === undefined ? null : <Widening from={base} to={next} />}
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
          <Button type="submit" variant="primary" disabled={!dirty || working}>
            {t("settings.save")}
          </Button>
          <Button
            variant="ghost"
            disabled={!dirty || working}
            onClick={() => {
              setDraft(toDraft(base));
              setErrors({});
              setError(undefined);
              passkey.reset();
            }}
          >
            {t("settings.undo")}
          </Button>
          <p role="status" className="text-xs text-text-muted">
            {saved && !dirty ? t("settings.saved") : ""}
          </p>
        </div>
        <PasskeyStatus action={passkey} />
        {error === undefined ? null : <ErrorNote error={error} alert />}
      </form>
    </DataPanel>
  );
};
