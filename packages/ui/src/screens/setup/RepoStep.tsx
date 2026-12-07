import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import type {
  AccountSummary,
  RegisterProjectResult,
  SetupAccessView,
  SetupStateView,
  StackView,
} from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { ErrorNote } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { Field } from "../../components/Field.js";
import { Segmented } from "../../components/Segmented.js";
import { StatusGlyph } from "../../components/StatusGlyph.js";
import { ApiError } from "../../data/api.js";
import { useHq } from "../../data/react.js";
import type { MessageKey } from "../../i18n/en.js";
import { ConnectAccount } from "../team/ConnectAccount.js";
import { StepFrame } from "./StepFrame.js";

type Way = "local" | "url" | "new";

const selectClass =
  "h-10 rounded-sm border-2 border-border-input bg-surface px-2 text-sm text-text";

/** Git tokens for every project (a project's own token is chosen in its Settings). */
const sharedTokens = (accounts: AccountSummary[]): AccountSummary[] =>
  accounts.filter(
    (a) =>
      (a.provider === "github" || a.provider === "gitlab") &&
      a.kind === "pat" &&
      a.hasSecret &&
      a.projectId === undefined,
  );

/** A token picker; "" is the newest one for the host (or none for a public repository). */
const TokenSelect = ({
  label,
  tokens,
  value,
  onChange,
  emptyLabel,
}: {
  label: string;
  tokens: AccountSummary[];
  value: string;
  onChange: (id: string) => void;
  emptyLabel: MessageKey;
}) => {
  const t = useT();
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <select
        className={`${selectClass} max-w-sm`}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        <option value="">{t(emptyLabel)}</option>
        {tokens.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label} ({a.provider === "github" ? "GitHub" : "GitLab"})
          </option>
        ))}
      </select>
    </label>
  );
};

/** The host of a remote address, for the sentence asking for its token. */
const hostOf = (remote: string): string => {
  try {
    return new URL(remote).hostname;
  } catch {
    return /@([^:/]+)[:/]/u.exec(remote)?.[1] ?? remote;
  }
};

/** The connected repository: its token's access, one-click protection, and its detected stack. */
const Connected = ({
  project,
  onChanged,
  onToken,
}: {
  project: NonNullable<SetupStateView["project"]>;
  onChanged: () => void;
  /** A token was connected: the wizard reads its state again. */
  onToken: () => void;
}) => {
  const t = useT();
  const hq = useHq();
  const [access, setAccess] = useState<SetupAccessView>();
  const [stack, setStack] = useState<StackView>();
  const [error, setError] = useState<ErrorText>();
  const [busy, setBusy] = useState(false);

  const call = useCallback(
    async <R,>(work: () => Promise<R>): Promise<R | undefined> => {
      setBusy(true);
      setError(undefined);
      try {
        return await work();
      } catch (e) {
        setError(errorText(t, e));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [t],
  );

  useEffect(() => {
    const api = hq.api();
    if (api === undefined) return;
    api
      .get<StackView>(`/api/projects/${encodeURIComponent(project.id)}/stack`)
      .then(setStack)
      .catch(() => undefined);
  }, [hq, project.id]);

  const base = `/api/setup/projects/${encodeURIComponent(project.id)}`;
  const check = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    const got = await call(() => api.send<SetupAccessView>("POST", `${base}/access`));
    if (got !== undefined) setAccess(got);
  };
  const protect = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    const got = await call(() => api.send<SetupAccessView>("POST", `${base}/protect`));
    if (got !== undefined) setAccess(got);
  };

  const flag = (ok: boolean, label: MessageKey) => (
    <li className="flex items-center gap-2">
      <StatusGlyph status={ok ? "passed" : "failed"} />
      <span>{t(label)}</span>
      <span className="sr-only">{t(ok ? "setup.yes" : "setup.no")}</span>
    </li>
  );

  return (
    <div className="flex flex-col gap-4" data-testid="setup-connected">
      <p className="text-sm">
        {t("setup.repo.connected", { name: project.name })}{" "}
        {project.remoteUrl === undefined ? null : (
          <span className="num text-xs text-text-muted" lang="en">
            {project.remoteUrl}
          </span>
        )}
      </p>
      {project.remoteUrl === undefined ? (
        <p className="max-w-prose text-xs text-accent">{t("setup.repo.noRemote")}</p>
      ) : !project.gitToken ? (
        // Registered from a folder or the CLI: no token was asked for yet (ADR 0070).
        <div className="flex flex-col gap-3" data-testid="setup-repo-needs-token">
          <p className="max-w-prose text-sm text-accent" role="status">
            {t(
              project.provider === "gitlab"
                ? "setup.repo.needsTokenGitlab"
                : "setup.repo.needsToken",
              {
                host: hostOf(project.remoteUrl),
              },
            )}
          </p>
          <ConnectAccount
            providers={project.provider === "gitlab" ? ["gitlab"] : ["github"]}
            projectId={project.id}
            defaultThisProject
            // A self-hosted GitLab: the token is for that instance, not gitlab.com.
            defaultBaseUrl={
              project.provider === "gitlab" && hostOf(project.remoteUrl) !== "gitlab.com"
                ? `https://${hostOf(project.remoteUrl)}`
                : ""
            }
            onConnected={onToken}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void check()}>
              {t("setup.repo.checkAccess")}
            </Button>
            {access !== undefined && !access.protected ? (
              <Button variant="primary" disabled={busy} onClick={() => void protect()}>
                {t("setup.repo.protect", { branch: access.defaultBranch })}
              </Button>
            ) : null}
          </div>
          {access === undefined ? null : (
            <ul className="flex flex-col gap-1 text-sm" data-testid="setup-access">
              {flag(access.canPush, "setup.repo.canPush")}
              {flag(access.canOpenPR, "setup.repo.canOpenPr")}
              {flag(access.protected, "setup.repo.protected")}
            </ul>
          )}
        </div>
      )}
      {stack === undefined || stack.stacks.length === 0 ? null : (
        <div className="flex flex-col gap-1 text-sm">
          <p>{t("setup.repo.stack", { stacks: stack.stacks.map((s) => s.label).join(", ") })}</p>
          <p className="max-w-prose text-xs text-text-muted">{t("setup.repo.stackLater")}</p>
        </div>
      )}
      <div>
        <Button variant="ghost" onClick={onChanged}>
          {t("setup.repo.another")}
        </Button>
      </div>
      {error === undefined ? null : <ErrorNote error={error} alert />}
    </div>
  );
};

/**
 * Step 4 (§1.11): connect the repository — a folder on this computer, an address HQ clones into its
 * home, or a new one (on GitHub or GitLab too, with the user's token). A repository already known asks
 * whether to open that project or make a new one (§1.4).
 */
export const RepoStep = ({
  state,
  onProject,
  onChanged,
  onNext,
}: {
  state: SetupStateView | undefined;
  onProject: (projectId: string | undefined) => void;
  /** Something the wizard reads changed (a token was connected). */
  onChanged: () => void;
  onNext: () => void;
}) => {
  const t = useT();
  const hq = useHq();
  const [way, setWay] = useState<Way>("local");
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [parentDir, setParentDir] = useState("");
  const [name, setName] = useState("");
  const [author, setAuthor] = useState({ name: "", email: "" });
  const [remote, setRemote] = useState(false);
  const [owner, setOwner] = useState("");
  const [visibility, setVisibility] = useState<"private" | "public">("private");
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [conflict, setConflict] = useState<string>();
  const [authorError, setAuthorError] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const [busy, setBusy] = useState(false);

  const loadAccounts = useCallback(async () => {
    const api = hq.api();
    if (api === undefined) return;
    setAccounts(await api.get<AccountSummary[]>("/api/accounts").catch(() => []));
  }, [hq]);
  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);
  const tokens = sharedTokens(accounts);

  const submit = async (onRemoteExists?: "open-existing" | "create-new"): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    setBusy(true);
    setError(undefined);
    const answer = onRemoteExists === undefined ? {} : { onRemoteExists };
    try {
      const result =
        way === "local"
          ? await api.send<RegisterProjectResult>("POST", "/api/projects", {
              path: path.trim(),
              ...answer,
            })
          : way === "url"
            ? await api.send<RegisterProjectResult>("POST", "/api/setup/clone", {
                url: url.trim(),
                ...(token === "" ? {} : { accountId: token }),
                ...answer,
              })
            : await api.send<RegisterProjectResult>("POST", "/api/setup/new", {
                parentDir: parentDir.trim(),
                name: name.trim(),
                ...(author.name.trim() === "" && author.email.trim() === ""
                  ? {}
                  : { author: { name: author.name.trim(), email: author.email.trim() } }),
                ...(remote && token !== ""
                  ? {
                      remote: {
                        accountId: token,
                        ...(owner.trim() === "" ? {} : { owner: owner.trim() }),
                        visibility,
                      },
                    }
                  : {}),
              });
      setConflict(undefined);
      onProject(result.project.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === "PROJECT_REMOTE_EXISTS") {
        setConflict(e.existingId ?? "");
      } else {
        setError(errorText(t, e));
      }
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (event: SyntheticEvent): void => {
    event.preventDefault();
    // Name and email go together (git needs both for the first commit), or neither is sent.
    const halfAuthor =
      way === "new" && (author.name.trim() === "") !== (author.email.trim() === "");
    setAuthorError(halfAuthor);
    if (halfAuthor) return;
    void submit();
  };

  const project = state?.project;
  return (
    <StepFrame
      titleKey="setup.step.repo"
      leadKey="setup.repo.lead"
      done={project?.gitToken === true}
      onNext={onNext}
    >
      {project !== undefined ? (
        <Connected
          project={project}
          onChanged={() => {
            onProject(undefined);
          }}
          onToken={onChanged}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <form className="flex flex-col gap-4" onSubmit={onSubmit} noValidate>
            <Segmented<Way>
              label={t("setup.repo.how")}
              value={way}
              onChange={(w) => {
                setWay(w);
                setConflict(undefined);
                setError(undefined);
              }}
              options={[
                { value: "local", label: t("setup.repo.local") },
                { value: "url", label: t("setup.repo.url") },
                { value: "new", label: t("setup.repo.new") },
              ]}
            />
            {way === "local" ? (
              <Field
                label={t("setup.repo.path")}
                hint={t("setup.repo.pathHint")}
                value={path}
                spellCheck={false}
                onChange={(e) => {
                  setPath(e.target.value);
                  setConflict(undefined);
                }}
              />
            ) : way === "url" ? (
              <>
                <Field
                  label={t("setup.repo.address")}
                  hint={t("setup.repo.addressHint")}
                  value={url}
                  spellCheck={false}
                  inputMode="url"
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setConflict(undefined);
                  }}
                />
                <TokenSelect
                  label={t("setup.repo.token")}
                  tokens={tokens}
                  value={token}
                  onChange={setToken}
                  emptyLabel="setup.repo.tokenNewest"
                />
              </>
            ) : (
              <>
                <Field
                  label={t("setup.repo.parent")}
                  hint={t("setup.repo.parentHint")}
                  value={parentDir}
                  spellCheck={false}
                  onChange={(e) => {
                    setParentDir(e.target.value);
                    setConflict(undefined);
                  }}
                />
                <Field
                  label={t("setup.repo.name")}
                  value={name}
                  spellCheck={false}
                  onChange={(e) => {
                    setName(e.target.value);
                    setConflict(undefined);
                  }}
                  className="max-w-sm"
                />
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 text-sm font-medium">{t("setup.repo.author")}</legend>
                  <p className="max-w-prose text-xs text-text-muted">
                    {t("setup.repo.authorHint")}
                  </p>
                  {authorError ? (
                    <p className="text-xs text-danger" role="alert">
                      {t("setup.repo.authorBoth")}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-3">
                    <Field
                      label={t("setup.repo.authorName")}
                      value={author.name}
                      onChange={(e) => {
                        setAuthor((a) => ({ ...a, name: e.target.value }));
                      }}
                    />
                    <Field
                      label={t("setup.repo.authorEmail")}
                      type="email"
                      value={author.email}
                      onChange={(e) => {
                        setAuthor((a) => ({ ...a, email: e.target.value }));
                      }}
                    />
                  </div>
                </fieldset>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={remote}
                    className="size-4 accent-[var(--accent)]"
                    onChange={(e) => {
                      setRemote(e.target.checked);
                    }}
                  />
                  {t("setup.repo.createRemote")}
                </label>
                {remote ? (
                  <div className="flex flex-col gap-3 border-l-2 border-border pl-4">
                    <TokenSelect
                      label={t("setup.repo.token")}
                      tokens={tokens}
                      value={token}
                      onChange={setToken}
                      emptyLabel="setup.repo.tokenPick"
                    />
                    <Field
                      label={t("setup.repo.owner")}
                      hint={t("setup.repo.ownerHint")}
                      value={owner}
                      onChange={(e) => {
                        setOwner(e.target.value);
                      }}
                      className="max-w-sm"
                    />
                    <Segmented<"private" | "public">
                      label={t("setup.repo.visibility")}
                      value={visibility}
                      onChange={setVisibility}
                      options={[
                        { value: "private", label: t("setup.repo.private") },
                        { value: "public", label: t("setup.repo.public") },
                      ]}
                    />
                  </div>
                ) : null}
              </>
            )}
            {conflict === undefined ? null : (
              <div className="flex flex-col gap-2 border-2 border-accent p-3 text-sm" role="alert">
                <p>{t("setup.repo.conflict", { id: conflict })}</p>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy} onClick={() => void submit("open-existing")}>
                    {t("setup.repo.openExisting")}
                  </Button>
                  <Button disabled={busy} onClick={() => void submit("create-new")}>
                    {t("setup.repo.createNew")}
                  </Button>
                </div>
              </div>
            )}
            <div>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || (way === "new" && remote && token === "")}
                aria-busy={busy}
              >
                {t(
                  way === "local"
                    ? "setup.repo.connect"
                    : way === "url"
                      ? "setup.repo.clone"
                      : "setup.repo.create",
                )}
              </Button>
            </div>
            {busy && way !== "local" ? (
              <p role="status" className="text-xs text-text-muted">
                {t("setup.repo.working")}
              </p>
            ) : null}
            {error === undefined ? null : <ErrorNote error={error} alert />}
          </form>
          {way === "local" ? null : (
            // Its own form, beside this one (forms do not nest).
            <details className="text-sm">
              <summary className="cursor-pointer">{t("setup.repo.addToken")}</summary>
              <div className="pt-3">
                <ConnectAccount
                  providers={["github", "gitlab"]}
                  onConnected={() => void loadAccounts()}
                />
              </div>
            </details>
          )}
        </div>
      )}
    </StepFrame>
  );
};
