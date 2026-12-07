import { useCallback, useEffect, useState } from "react";
import type { AccountSummary, SandboxMode, SetupStateView } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { ErrorNote } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Link } from "../../app/router.js";
import { Button } from "../../components/Button.js";
import { Field } from "../../components/Field.js";
import { Segmented } from "../../components/Segmented.js";
import { StatusGlyph } from "../../components/StatusGlyph.js";
import { isCancelled, passkeySupport, registerPasskey } from "../../data/passkey.js";
import { useHq } from "../../data/react.js";
import { ConnectAccount } from "../team/ConnectAccount.js";
import { TelegramSection } from "../settings/TelegramSection.js";
import { StepFrame } from "./StepFrame.js";

/** Step 3: where agents run (OQ-24: machine-wide, no passkey), with the plain trade-off. */
export const SandboxStep = ({
  state,
  sbxInstalled,
  onChanged,
  onNext,
}: {
  state: SetupStateView | undefined;
  sbxInstalled: boolean;
  onChanged: () => void;
  onNext: () => void;
}) => {
  const t = useT();
  const hq = useHq();
  const current = state?.sandboxMode ?? null;
  const [mode, setMode] = useState<SandboxMode | null>(current);
  const [error, setError] = useState<ErrorText>();
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined || mode === null) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.send("PUT", "/api/settings", { sandboxMode: mode });
      onChanged();
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <StepFrame
      titleKey="setup.step.sandbox"
      leadKey="setup.sandbox.lead"
      done={current !== null}
      onNext={onNext}
    >
      <Segmented<SandboxMode>
        label={t("settings.sandbox")}
        value={mode}
        onChange={setMode}
        options={[
          { value: "sbx", label: t("settings.sandbox.sbx") },
          { value: "lite", label: t("settings.sandbox.lite") },
        ]}
      />
      <p className="max-w-prose text-xs text-text-muted">
        {t(
          mode === null
            ? "settings.sandbox.unset"
            : mode === "sbx"
              ? "settings.sandbox.sbxBody"
              : "settings.sandbox.liteBody",
        )}
      </p>
      {mode === "sbx" && !sbxInstalled ? (
        <p className="max-w-prose text-xs text-accent">{t("setup.sandbox.sbxMissing")}</p>
      ) : null}
      {mode === "lite" ? (
        <p className="max-w-prose text-xs text-accent">{t("settings.sandbox.liteWarn")}</p>
      ) : null}
      {mode !== null && mode !== current ? (
        <div>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {t(mode === "lite" ? "settings.sandbox.useLite" : "settings.sandbox.useSbx")}
          </Button>
        </div>
      ) : null}
      {error === undefined ? null : <ErrorNote error={error} alert />}
    </StepFrame>
  );
};

/** Step 5: the AI accounts the agents use (Claude, ChatGPT / OpenAI). */
export const AccountsStep = ({
  state,
  onChanged,
  onNext,
}: {
  state: SetupStateView | undefined;
  onChanged: () => void;
  onNext: () => void;
}) => {
  const t = useT();
  const hq = useHq();
  const n = state?.aiAccounts ?? 0;
  // Which accounts are connected, so the user sees what "connected" means for each (a subscription
  // has no key: its agents sign in when they start).
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const load = useCallback(async () => {
    const api = hq.api();
    if (api === undefined) return;
    const all = await api.get<AccountSummary[]>("/api/accounts").catch(() => []);
    setAccounts(all.filter((a) => a.provider === "anthropic" || a.provider === "openai"));
  }, [hq]);
  useEffect(() => {
    void load();
  }, [load, n]);
  const subscription = accounts.some((a) => a.kind === "subscription" || a.kind === "oauth");
  return (
    <StepFrame
      titleKey="setup.step.accounts"
      leadKey="setup.accounts.lead"
      done={n > 0}
      onNext={onNext}
    >
      <p className="text-sm" data-testid="setup-ai-accounts">
        {t("setup.accounts.count", { n })}
      </p>
      {accounts.length === 0 ? null : (
        <ul className="flex flex-col gap-1 text-sm" aria-label={t("setup.accounts.listLabel")}>
          {accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <StatusGlyph status="passed" />
              <span className="font-medium">{a.label}</span>
              <span className="text-text-muted">
                {t(`team.provider.${a.provider}`)} · {t(`team.kind.${a.kind}`)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {subscription ? (
        <p className="max-w-prose text-xs text-text-muted">
          {t("setup.accounts.subscriptionNote")}
        </p>
      ) : null}
      <ConnectAccount providers={["anthropic", "openai"]} onConnected={onChanged} />
    </StepFrame>
  );
};

/** Step 6: the passkey that approves every merge (ADR 0011, OQ-29). */
export const PasskeyStep = ({
  state,
  onChanged,
  onNext,
}: {
  state: SetupStateView | undefined;
  onChanged: () => void;
  onNext: () => void;
}) => {
  const t = useT();
  const hq = useHq();
  const [name, setName] = useState("");
  const [phase, setPhase] = useState<"idle" | "device" | "cancelled">("idle");
  const [error, setError] = useState<ErrorText>();
  const has = state?.passkey === true;
  const support = passkeySupport();
  const add = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    setPhase("device");
    setError(undefined);
    try {
      await registerPasskey(
        api,
        name.trim() === "" ? t("passkeys.defaultName") : name.trim(),
        false,
      );
      setPhase("idle");
      onChanged();
    } catch (e) {
      if (isCancelled(e)) setPhase("cancelled");
      else {
        setPhase("idle");
        setError(errorText(t, e));
      }
    }
  };
  return (
    <StepFrame
      titleKey="setup.step.passkey"
      leadKey="setup.passkey.lead"
      done={has}
      onNext={onNext}
    >
      {has ? (
        <Link href="/passkeys" className="w-fit text-sm text-accent underline underline-offset-2">
          {t("setup.passkey.manage")}
        </Link>
      ) : support !== "ok" ? (
        <p className="max-w-prose text-sm" role="alert">
          {t("setup.passkey.unsupported")}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <Field
            label={t("passkeys.name")}
            value={name}
            placeholder={t("passkeys.defaultName")}
            onChange={(e) => {
              setName(e.target.value);
            }}
            className="max-w-sm"
          />
          <div>
            <Button variant="primary" disabled={phase === "device"} onClick={() => void add()}>
              {t("setup.passkey.create")}
            </Button>
          </div>
          <p role="status" className="text-xs text-text-muted">
            {phase === "device"
              ? t("passkeys.deviceFirst")
              : phase === "cancelled"
                ? t("passkey.cancelled")
                : ""}
          </p>
        </div>
      )}
      {error === undefined ? null : <ErrorNote error={error} alert />}
    </StepFrame>
  );
};

/** Optional: Telegram (§1.18), the same panel as Settings. */
export const TelegramStep = ({
  state,
  onChanged,
  onNext,
}: {
  state: SetupStateView | undefined;
  onChanged: () => void;
  onNext: () => void;
}) => (
  <StepFrame
    titleKey="setup.step.telegram"
    leadKey="setup.telegram.lead"
    done={state?.telegram.paired === true}
    onNext={onNext}
  >
    <TelegramSection onStatus={onChanged} />
  </StepFrame>
);

/** Last: the PRD — finishing the wizard opens the project's PRD screen to upload or paste it. */
export const PrdStep = ({
  state,
  canFinish,
  onFinish,
  busy,
}: {
  state: SetupStateView | undefined;
  canFinish: boolean;
  onFinish: () => void;
  busy: boolean;
}) => {
  const t = useT();
  const done = (state?.project?.inputs ?? 0) > 0;
  return (
    <StepFrame titleKey="setup.step.prd" leadKey="setup.prd.lead" done={done}>
      {canFinish ? null : <p className="max-w-prose text-sm">{t("setup.prd.notYet")}</p>}
      <div>
        <Button variant="primary" disabled={!canFinish || busy} onClick={onFinish}>
          {t(done ? "setup.finish" : "setup.finishToPrd")}
        </Button>
      </div>
    </StepFrame>
  );
};
