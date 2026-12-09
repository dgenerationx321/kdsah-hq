import { useEffect, useState } from "react";
import type { PasskeyWindow } from "@kdsah-hq/shared";
import { useFormat } from "../../app/format.js";
import { errorText, type ErrorText } from "../../app/errors.js";
import { ErrorNote, PasskeyStatus, usePasskeyAction } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { DataPanel } from "../../components/Panel.js";
import { Segmented } from "../../components/Segmented.js";
import { useHq } from "../../data/react.js";
import type { MessageKey } from "../../i18n/en.js";

/**
 * How long one passkey approval lasts on this machine (OQ-36, ADR 0082, the user's choice): every time,
 * 15 minutes, an hour, 8 hours, or never. Changing it is itself confirmed with the passkey, so no agent
 * can switch the passkey off; "never" says plainly what it gives up.
 */

interface PolicyView {
  window: PasskeyWindow;
  openUntil?: string;
}

const WINDOWS: readonly PasskeyWindow[] = ["always", "15m", "1h", "8h", "never"];
const LABEL: Record<PasskeyWindow, MessageKey> = {
  always: "settings.passkey.always",
  "15m": "settings.passkey.15m",
  "1h": "settings.passkey.1h",
  "8h": "settings.passkey.8h",
  never: "settings.passkey.never",
};

export const PasskeyWindowForm = () => {
  const t = useT();
  const f = useFormat();
  const hq = useHq();
  const passkey = usePasskeyAction();
  const [view, setView] = useState<PolicyView>();
  const [draft, setDraft] = useState<PasskeyWindow>();
  const [loadError, setLoadError] = useState<ErrorText>();
  useEffect(() => {
    let live = true;
    const load = (first: boolean) =>
      hq
        .api()
        ?.get<PolicyView>("/api/approvals/policy")
        .then((v) => {
          if (!live) return;
          setView(v);
          // Only the first read sets the choice: a later one refreshes the open window, not the draft.
          if (first) setDraft(v.window);
          setLoadError(undefined);
        })
        .catch((e: unknown) => {
          if (live) setLoadError(errorText(t, e));
        });
    void load(true);
    // A decision elsewhere may open a window; the note follows it.
    const timer = setInterval(() => void load(false), 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [hq, t]);
  if (view === undefined || draft === undefined) {
    return loadError === undefined ? null : (
      <DataPanel title={t("settings.passkey")}>
        <ErrorNote error={loadError} />
      </DataPanel>
    );
  }
  const changed = draft !== view.window;
  return (
    <DataPanel title={t("settings.passkey")}>
      <div className="flex flex-col gap-3" data-testid="passkey-window">
        <p className="max-w-prose text-sm text-text-muted">{t("settings.passkey.body")}</p>
        <Segmented
          label={t("settings.passkey")}
          value={draft}
          options={WINDOWS.map((w) => ({ value: w, label: t(LABEL[w]) }))}
          onChange={setDraft}
        />
        {draft === "never" ? (
          <p role="note" className="max-w-prose border-l-2 border-danger pl-3 text-sm">
            {t("settings.passkey.neverWarn")}
          </p>
        ) : null}
        {view.openUntil === undefined ? null : (
          <p className="text-xs text-text-muted">
            {t("settings.passkey.openUntil", { time: f.time(view.openUntil) })}
          </p>
        )}
        <div>
          <Button
            variant="primary"
            disabled={!changed || passkey.busy}
            onClick={() =>
              void passkey
                .run({ purpose: "approval-policy", window: draft }, (api, proof) =>
                  api.send<PolicyView>("PUT", "/api/approvals/policy", {
                    window: draft,
                    ...(proof === undefined ? {} : { approval: proof }),
                  }),
                )
                .then((next) => {
                  if (next !== undefined) {
                    setView(next);
                    setDraft(next.window);
                  }
                })
            }
          >
            {t("settings.passkey.save")}
          </Button>
        </div>
        <PasskeyStatus action={passkey} />
      </div>
    </DataPanel>
  );
};
