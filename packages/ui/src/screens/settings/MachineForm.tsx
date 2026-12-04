import { useState, type SyntheticEvent } from "react";
import {
  NOTIFY_EVENTS,
  type MachineSettingsView,
  type NotifyEvent,
  type SandboxMode,
} from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { ErrorNote } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { Field } from "../../components/Field.js";
import { DataPanel } from "../../components/Panel.js";
import { Segmented } from "../../components/Segmented.js";
import { Switch } from "../../components/Switch.js";
import { useHq } from "../../data/react.js";
import type { MessageKey } from "../../i18n/en.js";
import { fromNotifyDraft, toNotifyDraft, type NotifyDraft } from "./model.js";

const EVENT_LABEL: Record<NotifyEvent, MessageKey> = {
  needsYou: "settings.notify.needsYou",
  milestoneDone: "settings.notify.milestoneDone",
  gateFailed: "settings.notify.gateFailed",
  budget: "settings.notify.budget",
  rateLimit: "settings.notify.rateLimit",
  watchdog: "settings.notify.watchdog",
};

/**
 * This machine's settings (ADR 0056): where hired agents run (OQ-24: machine-wide, no passkey) and what
 * Telegram may send, with quiet hours. They live in `~/.kdsah-hq/settings.json`, never in the repo.
 */
export const MachineForm = ({
  view,
  onSaved,
}: {
  view: MachineSettingsView;
  onSaved: (view: MachineSettingsView) => void;
}) => {
  const t = useT();
  const hq = useHq();
  const [notify, setNotify] = useState<NotifyDraft>(() => toNotifyDraft(view.notifications));
  const [error, setError] = useState<ErrorText>();
  const [notifyError, setNotifyError] = useState<MessageKey>();
  const [status, setStatus] = useState<MessageKey>();
  const [busy, setBusy] = useState(false);

  const put = async (body: object, done: MessageKey): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    try {
      onSaved(await api.send<MachineSettingsView>("PUT", "/api/settings", body));
      setStatus(done);
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  const saveNotify = (event: SyntheticEvent): void => {
    event.preventDefault();
    const parsed = fromNotifyDraft(notify);
    if ("error" in parsed) {
      setNotifyError(parsed.error);
      return;
    }
    setNotifyError(undefined);
    void put({ notifications: parsed.settings }, "settings.notify.saved");
  };

  const dirty = JSON.stringify(toNotifyDraft(view.notifications)) !== JSON.stringify(notify);

  return (
    <DataPanel title={t("settings.machine")}>
      <div className="flex flex-col gap-5">
        <p className="max-w-prose text-xs text-text-muted">{t("settings.machine.body")}</p>
        {view.error === undefined ? null : (
          <p className="text-sm text-danger" role="alert">
            {t("settings.machine.unreadable")} <span lang="en">{view.error}</span>
          </p>
        )}
        <div className="flex flex-col gap-2" data-testid="sandbox-mode">
          <Segmented<SandboxMode>
            label={t("settings.sandbox")}
            // Unset: neither is chosen, and HQ hires no one until one is (OQ-24).
            value={view.sandboxMode ?? ("" as SandboxMode)}
            onChange={(mode) => {
              if (!busy) void put({ sandboxMode: mode }, "settings.sandbox.saved");
            }}
            options={[
              { value: "sbx", label: t("settings.sandbox.sbx") },
              { value: "lite", label: t("settings.sandbox.lite") },
            ]}
          />
          <p className="max-w-prose text-xs text-text-muted">
            {t(
              view.sandboxMode === null
                ? "settings.sandbox.unset"
                : view.sandboxMode === "sbx"
                  ? "settings.sandbox.sbxBody"
                  : "settings.sandbox.liteBody",
            )}
          </p>
          {view.sandboxMode === "lite" ? (
            <p className="max-w-prose text-xs text-accent">{t("settings.sandbox.liteWarn")}</p>
          ) : null}
        </div>
        <form
          className="flex flex-col gap-3"
          onSubmit={saveNotify}
          noValidate
          data-testid="notifications"
        >
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">{t("settings.notify")}</legend>
            <p className="max-w-prose text-xs text-text-muted">{t("settings.notify.body")}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {NOTIFY_EVENTS.map((e) => (
                <Switch
                  key={e}
                  label={t(EVENT_LABEL[e])}
                  checked={notify.events[e]}
                  onChange={(on) => {
                    setNotify((n) => ({ ...n, events: { ...n.events, [e]: on } }));
                  }}
                />
              ))}
            </div>
            <Switch
              label={t("settings.quiet")}
              checked={notify.quiet}
              onChange={(on) => {
                setNotify((n) => ({ ...n, quiet: on }));
              }}
            />
            {notify.quiet ? (
              <div className="flex flex-wrap gap-4">
                <Field
                  label={t("settings.quiet.from")}
                  type="time"
                  value={notify.from}
                  onChange={(e) => {
                    setNotify((n) => ({ ...n, from: e.target.value }));
                  }}
                />
                <Field
                  label={t("settings.quiet.to")}
                  type="time"
                  value={notify.to}
                  onChange={(e) => {
                    setNotify((n) => ({ ...n, to: e.target.value }));
                  }}
                  {...(notifyError === undefined ? {} : { error: t(notifyError) })}
                />
              </div>
            ) : null}
            <p className="max-w-prose text-xs text-text-muted">{t("settings.quiet.body")}</p>
          </fieldset>
          <div>
            <Button type="submit" disabled={!dirty || busy}>
              {t("settings.notify.save")}
            </Button>
          </div>
        </form>
        <p role="status" className="text-xs text-text-muted">
          {status === undefined ? "" : t(status)}
        </p>
        {error === undefined ? null : <ErrorNote error={error} alert />}
      </div>
    </DataPanel>
  );
};
