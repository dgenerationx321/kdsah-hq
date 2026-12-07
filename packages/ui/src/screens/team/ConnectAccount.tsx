import { useId, useRef, useState } from "react";
import {
  ACCOUNT_KINDS,
  SECRETLESS_KINDS,
  type AccountKind,
  type ConnectAccount as ConnectBody,
} from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { ErrorNote } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { Field } from "../../components/Field.js";
import { useHq } from "../../data/react.js";

/** The providers an agent or the git host uses (Telegram pairs in Settings, P3-12). */
export const PROVIDERS = ["anthropic", "openai", "github", "gitlab"] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * The body `POST /api/accounts` takes (`ConnectAccountSchema`), from the form's values: no secret for
 * a CLI login (subscription, OAuth), the base URL only for GitLab, the project only for git tokens.
 */
export const connectBody = (input: {
  provider: Provider;
  kind: AccountKind;
  label: string;
  secret: string;
  baseUrl: string;
  projectId?: string;
}): Omit<ConnectBody, "projectId"> & { projectId?: string } => {
  const git = input.provider === "github" || input.provider === "gitlab";
  return {
    provider: input.provider,
    kind: input.kind,
    label: input.label.trim(),
    ...(SECRETLESS_KINDS.includes(input.kind) ? {} : { secret: input.secret }),
    ...(input.provider === "gitlab" && input.baseUrl.trim() !== ""
      ? { baseUrl: input.baseUrl.trim() }
      : {}),
    ...(git && input.projectId !== undefined ? { projectId: input.projectId } : {}),
  };
};

const selectClass =
  "h-10 rounded-sm border-2 border-border-input bg-surface px-2 text-sm text-text";

/**
 * Connect an account (§1.6, ADR 0010). The secret goes straight to the API, which puts it in the OS
 * keychain: it lives only in the password field (never in state, a store or storage) and the field is
 * emptied the moment it is sent.
 */
export const ConnectAccount = ({
  projectId,
  onConnected,
  providers = PROVIDERS,
  defaultThisProject = false,
  defaultBaseUrl = "",
}: {
  /** The project a git token may be limited to; absent (the setup wizard): every project. */
  projectId?: string;
  onConnected: () => void;
  /** The providers offered (the wizard asks for AI accounts and git tokens in separate steps). */
  providers?: readonly Provider[];
  /** Start with "this project only" ticked (a token asked for one repository, ADR 0070). */
  defaultThisProject?: boolean;
  /** A self-hosted GitLab address to start with (from the repository's remote). */
  defaultBaseUrl?: string;
}) => {
  const t = useT();
  const hq = useHq();
  const id = useId();
  const secret = useRef<HTMLInputElement>(null);
  const [provider, setProvider] = useState<Provider>(providers[0] ?? "anthropic");
  const [kind, setKind] = useState<AccountKind>(
    ACCOUNT_KINDS[providers[0] ?? "anthropic"][0] ?? "api_key",
  );
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState(defaultBaseUrl);
  const [thisProject, setThisProject] = useState(defaultThisProject);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const secretless = SECRETLESS_KINDS.includes(kind);
  const git = provider === "github" || provider === "gitlab";

  const submit = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    setBusy(true);
    setError(undefined);
    setDone(false);
    const body = connectBody({
      provider,
      kind,
      label,
      secret: secret.current?.value ?? "",
      baseUrl,
      ...(thisProject && projectId !== undefined ? { projectId } : {}),
    });
    // Out of the page at once, whatever the answer.
    if (secret.current !== null) secret.current.value = "";
    try {
      await api.send("POST", "/api/accounts", body);
      setLabel("");
      setBaseUrl("");
      setDone(true);
      onConnected();
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      autoComplete="off"
      className="flex flex-col gap-3 border-t border-border pt-4"
      aria-labelledby={`${id}-title`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h4 id={`${id}-title`} className="text-sm font-medium">
        {t("team.connect.title")}
      </h4>
      <div className="flex flex-wrap gap-3">
        <span className="flex flex-col gap-1">
          <label htmlFor={`${id}-provider`} className="text-sm font-medium">
            {t("team.connect.provider")}
          </label>
          <select
            id={`${id}-provider`}
            className={selectClass}
            value={provider}
            onChange={(e) => {
              const next = e.target.value as Provider;
              setProvider(next);
              setKind(ACCOUNT_KINDS[next][0] ?? "api_key");
              setDone(false);
            }}
          >
            {providers.map((value) => (
              <option key={value} value={value}>
                {t(`team.provider.${value}`)}
              </option>
            ))}
          </select>
        </span>
        <span className="flex flex-col gap-1">
          <label htmlFor={`${id}-kind`} className="text-sm font-medium">
            {t("team.connect.kind")}
          </label>
          <select
            id={`${id}-kind`}
            className={selectClass}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as AccountKind);
              setDone(false);
            }}
          >
            {ACCOUNT_KINDS[provider].map((value) => (
              <option key={value} value={value}>
                {t(`team.kind.${value}`)}
              </option>
            ))}
          </select>
        </span>
      </div>
      <Field
        label={t("team.connect.label")}
        hint={t("team.connect.labelHint")}
        value={label}
        maxLength={60}
        required
        onChange={(e) => {
          setLabel(e.target.value);
        }}
      />
      {secretless ? (
        <p className="text-xs text-text-muted">{t("team.connect.cliLogin")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-secret`} className="text-sm font-medium">
            {t(git ? "team.connect.token" : "team.connect.key")}
          </label>
          <input
            id={`${id}-secret`}
            ref={secret}
            type="password"
            // A browser or extension must never offer to save the key (ADR 0010: only the keychain).
            autoComplete="new-password"
            data-1p-ignore=""
            data-lpignore="true"
            data-bwignore=""
            data-form-type="other"
            spellCheck={false}
            minLength={8}
            maxLength={1024}
            required
            aria-describedby={`${id}-secret-hint`}
            className="h-10 rounded-sm border-2 border-border-input bg-surface px-3 text-sm text-text"
          />
          <p id={`${id}-secret-hint`} className="text-xs text-text-muted">
            {t("team.connect.secretHint")}
          </p>
        </div>
      )}
      {provider === "gitlab" ? (
        <Field
          label={t("team.connect.baseUrl")}
          hint={t("team.connect.baseUrlHint")}
          type="url"
          value={baseUrl}
          onChange={(e) => {
            setBaseUrl(e.target.value);
          }}
        />
      ) : null}
      {git && projectId !== undefined ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={thisProject}
            className="size-4 accent-[var(--accent)]"
            onChange={(e) => {
              setThisProject(e.target.checked);
            }}
          />
          {t("team.connect.thisProject")}
        </label>
      ) : null}
      <div>
        <Button type="submit" variant="primary" disabled={busy} aria-busy={busy}>
          {t("team.connect.submit")}
        </Button>
      </div>
      <div role="status" className="min-h-5 text-sm">
        {done ? <p className="text-ok">{t("team.connect.done")}</p> : null}
      </div>
      {error === undefined ? null : <ErrorNote error={error} alert />}
    </form>
  );
};
