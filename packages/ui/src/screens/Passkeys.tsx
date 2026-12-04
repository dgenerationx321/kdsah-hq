import { useCallback, useEffect, useState } from "react";
import { useFormat } from "../app/format.js";
import { errorText, type ErrorText } from "../app/errors.js";
import { ErrorNote } from "../app/passkey.js";
import { useT } from "../app/prefs.js";
import { PrefsBar } from "../app/PrefsBar.js";
import { Link } from "../app/router.js";
import { usePageTitle } from "../app/title.js";
import { Button } from "../components/Button.js";
import { Field } from "../components/Field.js";
import { DataPanel, HudPanel } from "../components/Panel.js";
import { PixelIcon } from "../components/PixelIcon.js";
import {
  isCancelled,
  passkeySupport,
  registerPasskey,
  type PasskeySummary,
} from "../data/passkey.js";
import { useHq } from "../data/react.js";

/** A command, the same in every language. */
const RESET_COMMAND = "npx kdsah-hq passkeys reset";

type AddPhase = "idle" | "device" | "added" | "cancelled" | "error";

/**
 * Passkeys (§1.13, ADR 0011, ADR 0051): the ones HQ trusts, and adding another. The first needs no
 * approval (only while no agent runs); every later one is confirmed with an existing passkey first,
 * so the device prompt may appear twice. Resetting stays in the CLI, where only the user can reach it.
 */
export const Passkeys = () => {
  const t = useT();
  const f = useFormat();
  const hq = useHq();
  usePageTitle([t("passkeys.title"), t("app.name")]);
  const [list, setList] = useState<PasskeySummary[]>();
  const [loadError, setLoadError] = useState<ErrorText>();
  const [name, setName] = useState("");
  const [phase, setPhase] = useState<AddPhase>("idle");
  const [error, setError] = useState<ErrorText>();
  const support = passkeySupport();

  const load = useCallback(async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    try {
      setList(await api.get<PasskeySummary[]>("/api/passkeys"));
      setLoadError(undefined);
    } catch (e) {
      setLoadError(errorText(t, e));
    }
  }, [hq, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined || list === undefined) return;
    setPhase("device");
    setError(undefined);
    try {
      await registerPasskey(
        api,
        name.trim() === "" ? t("passkeys.defaultName") : name.trim(),
        list.length > 0,
      );
      setPhase("added");
      await load();
    } catch (e) {
      if (isCancelled(e)) {
        setPhase("cancelled");
      } else if (e instanceof Error && e.name === "InvalidStateError") {
        // The device already holds one of HQ's passkeys (they are excluded at creation).
        setPhase("error");
        setError({ lead: t("passkeys.alreadyOnDevice") });
      } else {
        setPhase("error");
        setError(errorText(t, e));
      }
    }
  };

  const first = list?.length === 0;
  const status =
    phase === "device"
      ? t(first ? "passkeys.deviceFirst" : "passkeys.deviceMore")
      : phase === "added"
        ? t("passkeys.added")
        : phase === "cancelled"
          ? t("passkey.cancelled")
          : undefined;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 px-4 py-8">
      <HudPanel>
        <div className="flex flex-col gap-3">
          <Link href="/" className="text-sm text-text-muted underline underline-offset-4">
            {t("passkeys.toLobby")}
          </Link>
          <h1 data-page-heading tabIndex={-1} className="flex items-center gap-3">
            <PixelIcon name="key" size={20} />
            <span>{t("passkeys.title")}</span>
          </h1>
          <p className="max-w-prose text-sm text-text-muted">{t("passkeys.lead")}</p>
        </div>
      </HudPanel>

      <DataPanel title={t("passkeys.listTitle")}>
        {loadError !== undefined ? (
          <div className="flex flex-col items-start gap-2">
            <ErrorNote error={loadError} alert />
            <Button size="sm" onClick={() => void load()}>
              {t("conn.retry")}
            </Button>
          </div>
        ) : list === undefined ? (
          <p className="text-sm text-text-muted">{t("app.loading")}</p>
        ) : list.length === 0 ? (
          <p className="text-sm" data-testid="passkeys-empty">
            {t("passkeys.none")}
          </p>
        ) : (
          <ul className="flex flex-col" data-testid="passkeys">
            {list.map((key) => (
              <li
                key={key.id}
                className="grid grid-cols-1 gap-1 border-b border-border py-3 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-baseline sm:gap-6"
              >
                <span className="truncate font-medium">{key.name}</span>
                <span className="num text-xs text-text-muted">
                  {t("passkeys.addedAt", { when: f.dateTime(key.createdAt) })}
                </span>
                <span className="num text-xs text-text-muted">
                  {key.lastUsedAt === undefined
                    ? t("passkeys.neverUsed")
                    : t("passkeys.usedAt", { when: f.dateTime(key.lastUsedAt) })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </DataPanel>

      <DataPanel title={t(first ? "passkeys.addFirstTitle" : "passkeys.addTitle")}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <p className="max-w-prose text-sm text-text-muted">
            {t(first ? "passkeys.addFirstBody" : "passkeys.addBody")}
          </p>
          <Field
            label={t("passkeys.name")}
            hint={t("passkeys.nameHint")}
            value={name}
            placeholder={t("passkeys.defaultName")}
            maxLength={60}
            autoComplete="off"
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <div>
            <Button
              type="submit"
              variant="primary"
              disabled={support !== "ok" || list === undefined || phase === "device"}
              aria-busy={phase === "device"}
            >
              {t("passkeys.add")}
            </Button>
          </div>
          <div className="flex min-h-5 flex-col gap-1 text-sm" role="status" aria-live="polite">
            {support !== "ok" ? (
              <p className="text-danger">
                {t(support === "notLocalhost" ? "passkey.notLocalhost" : "passkey.unsupported")}
              </p>
            ) : null}
            {status === undefined ? null : (
              <p className={phase === "added" ? "text-ok" : "text-text-muted"}>{status}</p>
            )}
          </div>
          {phase === "error" && error !== undefined ? <ErrorNote error={error} alert /> : null}
        </form>
      </DataPanel>

      <p className="text-xs text-text-muted">
        {t("passkeys.resetHint")} <code className="num">{RESET_COMMAND}</code>
      </p>
      <PrefsBar />
    </main>
  );
};
