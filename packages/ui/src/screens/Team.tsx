import { useCallback, useEffect, useState } from "react";
import type { AccountSummary, AgentView } from "@kdsah-hq/shared";
import type { SigninQueueItem } from "@kdsah-hq/core";
import { openAgent } from "../app/controls.js";
import { errorText, type ErrorText } from "../app/errors.js";
import { useFormat } from "../app/format.js";
import { ErrorNote } from "../app/passkey.js";
import { useT } from "../app/prefs.js";
import { Button } from "../components/Button.js";
import { DataPanel } from "../components/Panel.js";
import { StatusBadge } from "../components/StatusGlyph.js";
import { useHq, useHqState } from "../data/react.js";
import type { ProjectState } from "../data/selectors.js";
import type { MessageKey } from "../i18n/en.js";
import { agentStatusLabel, agentStatusShape } from "../shell/agent-status.js";
import { ConnectAccount } from "./team/ConnectAccount.js";
import { agentCost, currentTask, teamByRole, toHire } from "./team/model.js";

/** Accounts as `GET /api/accounts` lists them, by id (re-read after a connect). */
const useAccounts = (): {
  accounts: AccountSummary[] | undefined;
  error: ErrorText | undefined;
  reload: () => void;
} => {
  const hq = useHq();
  const t = useT();
  const [accounts, setAccounts] = useState<AccountSummary[]>();
  const [error, setError] = useState<ErrorText>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const api = hq.api();
    if (api === undefined) return;
    let live = true;
    api.get<AccountSummary[]>("/api/accounts").then(
      (list) => {
        if (live) {
          setAccounts(list);
          setError(undefined);
        }
      },
      (e: unknown) => {
        if (live) setError(errorText(t, e));
      },
    );
    return () => {
      live = false;
    };
  }, [hq, t, attempt]);
  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);
  return { accounts, error, reload };
};

/** One agent's row: who, state, tier, CLI, account, cost and task; it opens the drawer. */
const AgentRowButton = ({
  projectId,
  agent,
  state,
  account,
}: {
  projectId: string;
  agent: AgentView;
  state: ProjectState;
  account: AccountSummary | undefined;
}) => {
  const t = useT();
  const f = useFormat();
  const cost = agentCost(state, agent.id);
  const task = currentTask(state, agent.id);
  return (
    <li>
      <button
        type="button"
        onClick={() => {
          openAgent(projectId, agent.id);
        }}
        className="grid w-full grid-cols-1 gap-x-6 gap-y-1 border-b border-border px-1 py-3 text-left text-sm last:border-b-0 hover:bg-raised md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
        data-testid="team-agent"
      >
        <span className="flex min-w-0 flex-col gap-1">
          <span className="font-medium">{agent.name}</span>
          <span className="self-start">
            <StatusBadge
              status={agentStatusShape(agent) ?? "stopped"}
              label={t(agentStatusLabel(agent))}
            />
          </span>
        </span>
        <span className="flex flex-col gap-0.5 text-xs text-text-muted">
          <span>
            {agent.cli === "codex" ? "Codex" : "Claude Code"}
            {agent.modelTier === undefined ? "" : ` · ${t(`inbox.team.tier.${agent.modelTier}`)}`}
          </span>
          <span>{account?.label ?? t("team.noAccount")}</span>
        </span>
        <span className="text-xs text-text-muted">
          {task === undefined ? (
            t("team.noTask")
          ) : (
            <>
              <span className="num">{task.id}</span> <span lang="en">{task.title}</span>
            </>
          )}
        </span>
        <span className="num text-xs md:text-right">
          {cost === undefined
            ? f.usd(0)
            : cost.apiUsd > 0
              ? f.usd(cost.apiUsd)
              : t("team.equivalent", { cost: f.usd(cost.equivalentUsd) })}
        </span>
      </button>
    </li>
  );
};

const SIGNIN: Record<SigninQueueItem["status"], MessageKey> = {
  needed: "team.signin.needed",
  started: "team.signin.started",
  failed: "team.signin.failed",
  done: "team.signin.done",
};

/** The "Sign in agents" queue (§1.6): who still has to log in to their CLI; each opens its terminal. */
const SigninQueue = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const t = useT();
  const hq = useHq();
  const [queue, setQueue] = useState<SigninQueueItem[]>();
  const [error, setError] = useState<ErrorText>();
  // Read again when an agent or its sign-in moves.
  const key = JSON.stringify([state.signins, Object.keys(state.agents).length]);
  useEffect(() => {
    const api = hq.api();
    if (api === undefined) return;
    let live = true;
    api.get<SigninQueueItem[]>(`/api/projects/${encodeURIComponent(projectId)}/signin-queue`).then(
      (q) => {
        if (live) {
          setQueue(q);
          setError(undefined);
        }
      },
      (e: unknown) => {
        if (live) setError(errorText(t, e));
      },
    );
    return () => {
      live = false;
    };
  }, [hq, projectId, key, t]);
  return (
    <DataPanel title={t("team.signin.title")}>
      {error !== undefined ? (
        <ErrorNote error={error} />
      ) : queue === undefined ? (
        <p className="text-sm text-text-muted">{t("app.loadingScreen")}</p>
      ) : queue.length === 0 ? (
        <p className="text-sm text-text-muted" data-testid="signin-empty">
          {t("team.signin.none")}
        </p>
      ) : (
        <>
          <p className="mb-2 text-xs text-text-muted">{t("team.signin.body")}</p>
          <ol className="flex flex-col gap-2" data-testid="signin-queue">
            {queue.map((item) => (
              <li key={item.agentId} className="flex flex-wrap items-center gap-3 text-sm">
                <span className="font-medium">{item.name}</span>
                <span className="text-xs text-text-muted">
                  {item.cli === "codex" ? "Codex" : "Claude Code"}
                </span>
                <StatusBadge
                  status={item.status === "failed" ? "failed" : "needsYou"}
                  label={t(SIGNIN[item.status])}
                />
                {item.detail === undefined ? null : (
                  <span className="text-xs text-text-muted" lang="en">
                    {item.detail}
                  </span>
                )}
                <Button
                  size="sm"
                  onClick={() => {
                    openAgent(projectId, item.agentId);
                  }}
                >
                  {t("team.signin.open")}
                </Button>
              </li>
            ))}
          </ol>
        </>
      )}
    </DataPanel>
  );
};

/** Accounts (§1.6, ADR 0010): what is connected, and connecting one. Secrets are never shown. */
const Accounts = ({
  projectId,
  accounts,
  error,
  reload,
}: {
  projectId: string;
  accounts: AccountSummary[] | undefined;
  error: ErrorText | undefined;
  reload: () => void;
}) => {
  const t = useT();
  return (
    <DataPanel title={t("team.accounts.title")}>
      <div className="flex flex-col gap-4">
        {error !== undefined ? (
          <ErrorNote error={error} />
        ) : accounts === undefined ? (
          <p className="text-sm text-text-muted">{t("app.loadingScreen")}</p>
        ) : accounts.length === 0 ? (
          <p className="text-sm text-text-muted">{t("team.accounts.none")}</p>
        ) : (
          <ul className="flex flex-col" data-testid="accounts">
            {accounts.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-baseline gap-3 border-b border-border py-2 text-sm last:border-b-0"
              >
                <span className="font-medium">{a.label}</span>
                <span className="text-xs text-text-muted">
                  {t(`team.provider.${a.provider}`)} · {t(`team.kind.${a.kind}`)}
                </span>
                <span className="text-xs text-text-muted">
                  {t(a.hasSecret ? "team.accounts.stored" : "team.accounts.cliLogin")}
                </span>
              </li>
            ))}
          </ul>
        )}
        <ConnectAccount projectId={projectId} onConnected={reload} />
      </div>
    </DataPanel>
  );
};

/** The Team screen (§1.15): agents by role, hiring, the sign-in queue and accounts. */
export const Team = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const state = useHqState((s) => s.connections[projectId]?.state);
  // One read for the rows and the panel, so a connect updates both.
  const { accounts, error, reload } = useAccounts();
  if (state === undefined) {
    return <p className="text-sm text-text-muted">{t("app.loadingProject")}</p>;
  }
  const groups = teamByRole(state);
  const hire = toHire(state);
  const byId = new Map((accounts ?? []).map((a) => [a.id, a]));
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <DataPanel title={t("team.agents.title")}>
          {groups.length === 0 ? (
            <p className="text-sm text-text-muted">{t("team.agents.none")}</p>
          ) : (
            <div className="flex flex-col gap-4" data-testid="team">
              {groups.map((group) => (
                <section key={group.role} aria-labelledby={`role-${group.role}`}>
                  <h4 id={`role-${group.role}`} className="mb-1 text-xs text-text-muted">
                    {group.role}
                  </h4>
                  <ul>
                    {group.agents.map((agent) => (
                      <AgentRowButton
                        key={agent.id}
                        projectId={projectId}
                        agent={agent}
                        state={state}
                        account={
                          agent.accountId === undefined ? undefined : byId.get(agent.accountId)
                        }
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
          {hire.length === 0 ? null : (
            <div
              className="mt-4 flex flex-col gap-1 border-t border-border pt-3"
              data-testid="to-hire"
            >
              <h4 className="text-xs text-text-muted">{t("team.hire.title")}</h4>
              <ul className="flex flex-col gap-0.5 text-sm">
                {hire.map((h) => (
                  <li key={h.role}>{t("team.hire.line", { role: h.role, n: h.missing })}</li>
                ))}
              </ul>
            </div>
          )}
        </DataPanel>
        <SigninQueue projectId={projectId} state={state} />
      </div>
      <Accounts projectId={projectId} accounts={accounts} error={error} reload={reload} />
    </div>
  );
};
