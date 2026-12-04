import { useCallback, useEffect, useRef, useState } from "react";
import { isExfilRisk } from "@kdsah-hq/core";
import type { AllowlistView, NetworkView } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { useFormat, useNow } from "../../app/format.js";
import { ErrorNote } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Link, projectPath } from "../../app/router.js";
import { Button } from "../../components/Button.js";
import { DataPanel } from "../../components/Panel.js";
import { useHq, useHqState } from "../../data/react.js";
import type { ProjectState } from "../../data/selectors.js";
import type { MessageKey } from "../../i18n/en.js";
import {
  activeGrants,
  blockedLog,
  blockedState,
  requestHistory,
  teamKey,
  type BlockedGroup,
} from "./network.js";

const LAYER: Record<AllowlistView["entries"][number]["layer"], MessageKey> = {
  base: "network.layer.base",
  stack: "network.layer.stack",
  role: "network.layer.role",
  project: "network.layer.project",
  grant: "network.layer.grant",
};

const SCOPE: Record<"hour" | "agent" | "project", MessageKey> = {
  hour: "inbox.access.hour",
  agent: "inbox.access.agent",
  project: "inbox.access.project",
};

const STATUS: Record<"pending" | "granted" | "denied", MessageKey> = {
  pending: "network.request.pending",
  granted: "network.request.granted",
  denied: "network.request.denied",
};

const BLOCKED_NOTE: Record<"reading" | "notDomain" | "allowed" | "gone", MessageKey> = {
  reading: "network.loading",
  notDomain: "network.blocked.notDomain",
  allowed: "network.blocked.allowed",
  gone: "network.blocked.gone",
};

/** A warning for sites that let data out easily (§1.7), shown wherever such a domain appears. */
const Exfil = ({ domain }: { domain: string }) => {
  const t = useT();
  return isExfilRisk(domain) ? (
    <span className="text-xs text-danger" title={t("network.exfil")}>
      <span aria-hidden="true">{t("network.exfil.short")}</span>
      <span className="sr-only">{t("network.exfil")}</span>
    </span>
  ) : null;
};

/** One agent's blocked requests to one host, and what can be done about it. */
const BlockedRow = ({
  projectId,
  group,
  state,
  allowlists,
  onAsked,
}: {
  projectId: string;
  group: BlockedGroup;
  state: ProjectState;
  allowlists: Readonly<Record<string, AllowlistView>> | undefined;
  onAsked: () => void;
}) => {
  const row = group.latest;
  const t = useT();
  const f = useFormat();
  const now = useNow();
  const hq = useHq();
  const [error, setError] = useState<ErrorText>();
  const [busy, setBusy] = useState(false);
  const agent = state.agents[row.agentId]?.name ?? row.agentId;
  const what = blockedState(group, state, allowlists);
  const ask = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) {
      setError({ lead: t("app.noToken") });
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await api.send("POST", `/api/projects/${encodeURIComponent(projectId)}/access-requests`, {
        agentId: row.agentId,
        kind: "domain",
        value: group.host,
      });
      onAsked();
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-1 border-t border-border py-2 text-sm" data-testid="blocked">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="num break-all" lang="en">
          {group.host}
          {row.port === undefined ? "" : `:${String(row.port)}`}
        </span>
        <Exfil domain={group.host} />
        <span className="text-xs text-text-muted">
          {t("network.blocked.line", {
            agent,
            via: t(row.via === "proxy" ? "network.via.proxy" : "network.via.sbx"),
            when: f.ago(row.at, now),
          })}
          {group.count > 1 ? ` · ${t("network.blocked.times", { n: f.count(group.count) })}` : ""}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {what.kind === "ask" ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              void ask();
            }}
          >
            {t("network.blocked.ask", { agent })}
          </Button>
        ) : what.kind === "waiting" ? (
          <Link href={projectPath(projectId, "inbox")} data-action={what.actionId}>
            {t("network.blocked.waiting")}
          </Link>
        ) : (
          <span className="text-text-muted">{t(BLOCKED_NOTE[what.kind])}</span>
        )}
      </div>
      {error === undefined ? null : <ErrorNote error={error} alert />}
    </li>
  );
};

/**
 * Settings → Network (§1.7 Visibility, ADR 0057): each agent's effective list with the layer every entry
 * came from, the grants in force, every access request, and the blocked requests with "ask on the
 * agent's behalf" (the user then decides in the Inbox, with the passkey, like any request).
 */
export const NetworkSection = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const f = useFormat();
  const now = useNow();
  const hq = useHq();
  const state = useHqState((s) => s.connections[projectId]?.state);
  const [view, setView] = useState<NetworkView>();
  const [error, setError] = useState<ErrorText>();
  // The lists change with grants, expiry (checked each minute), the settings and the team: read them
  // again then — not on every agent state change.
  const grants = state?.grants;
  const settings = state?.settings.current;
  const teamLists = state === undefined ? "" : teamKey(state);
  // Only the newest read is shown: an earlier answer arriving late never replaces a later one.
  const seq = useRef(0);
  const tRef = useRef(t);
  tRef.current = t;

  const load = useCallback(async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined) return;
    seq.current += 1;
    const mine = seq.current;
    try {
      const next = await api.get<NetworkView>(
        `/api/projects/${encodeURIComponent(projectId)}/network`,
      );
      if (mine !== seq.current) return;
      setView(next);
      setError(undefined);
    } catch (e) {
      if (mine === seq.current) setError(errorText(tRef.current, e));
    }
  }, [hq, projectId]);

  useEffect(() => {
    void load();
  }, [load, grants, settings, teamLists, now]);

  if (state === undefined) return null;
  const blocked = blockedLog(state);
  const requests = requestHistory(state);
  const inForce = activeGrants(state, now);
  const members = Object.values(state.agents).filter((a) => a.status !== "stopped");

  return (
    <DataPanel title={t("network.title")}>
      <div className="flex flex-col gap-6" data-testid="network">
        <p className="max-w-prose text-xs text-text-muted">{t("network.body")}</p>
        {error === undefined ? null : <ErrorNote error={error} alert />}
        {view?.configError == null ? null : (
          <p className="text-sm text-danger" role="alert">
            {t("network.configError")} <span lang="en">{view.configError}</span>
          </p>
        )}

        <section aria-labelledby="net-agents" className="flex flex-col gap-2">
          <h3 id="net-agents" className="text-sm font-medium">
            {t("network.agents")}
          </h3>
          {members.length === 0 ? (
            <p className="text-sm text-text-muted">{t("network.noAgents")}</p>
          ) : (
            members.map((agent) => {
              const list = view?.allowlists[agent.id];
              return (
                <details key={agent.id} className="border-2 border-border" data-testid="allowlist">
                  <summary className="cursor-pointer px-3 py-2 text-sm">
                    <span className="font-medium">{agent.name}</span>{" "}
                    <span className="text-xs text-text-muted">
                      {list === undefined
                        ? t("network.loading")
                        : list.open
                          ? t("network.open")
                          : list.entries.length === 1
                            ? t("network.count.one")
                            : t("network.count", { n: f.count(list.entries.length) })}
                    </span>
                  </summary>
                  {list === undefined ? null : (
                    <ul className="flex flex-col px-3 pb-2">
                      {list.open ? (
                        <li className="py-1 text-sm text-accent">{t("network.openWarn")}</li>
                      ) : null}
                      {list.entries.map((e) => (
                        <li
                          key={e.domain}
                          className="flex flex-wrap items-baseline gap-x-3 border-t border-border py-1 text-sm"
                        >
                          <span className="num break-all" lang="en">
                            {e.domain}
                          </span>
                          <span className="text-xs text-text-muted">{t(LAYER[e.layer])}</span>
                          {e.expiresAt === undefined ? null : (
                            <span className="text-xs text-text-muted">
                              {t("network.ends", { when: f.ago(e.expiresAt, now) })}
                            </span>
                          )}
                          <Exfil domain={e.domain} />
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              );
            })
          )}
        </section>

        <section aria-labelledby="net-blocked" className="flex flex-col gap-1">
          <h3 id="net-blocked" className="text-sm font-medium">
            {t("network.blocked")}
          </h3>
          <p className="max-w-prose text-xs text-text-muted">{t("network.blocked.body")}</p>
          {blocked.length === 0 ? (
            <p className="text-sm text-text-muted">{t("network.blocked.none")}</p>
          ) : (
            <ul>
              {blocked.map((group) => (
                <BlockedRow
                  key={`${group.agentId} ${group.host}`}
                  projectId={projectId}
                  group={group}
                  state={state}
                  allowlists={view?.allowlists}
                  onAsked={() => {
                    void load();
                  }}
                />
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="net-grants" className="flex flex-col gap-1">
          <h3 id="net-grants" className="text-sm font-medium">
            {t("network.grants")}
          </h3>
          {inForce.length === 0 ? (
            <p className="text-sm text-text-muted">{t("network.grants.none")}</p>
          ) : (
            <ul data-testid="grants">
              {inForce.map((g) => (
                <li
                  key={g.id}
                  className="flex flex-wrap items-baseline gap-x-3 border-t border-border py-1 text-sm"
                >
                  <span className="num break-all" lang="en">
                    {g.value}
                  </span>
                  <span className="text-xs text-text-muted">
                    {g.agentId === undefined
                      ? t(SCOPE.project)
                      : `${state.agents[g.agentId]?.name ?? g.agentId} · ${t(SCOPE[g.scope])}`}
                  </span>
                  {g.expiresAt === undefined ? null : (
                    <span className="text-xs text-text-muted">
                      {t("network.ends", { when: f.ago(g.expiresAt, now) })}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="net-requests" className="flex flex-col gap-1">
          <h3 id="net-requests" className="text-sm font-medium">
            {t("network.requests")}
          </h3>
          {requests.length === 0 ? (
            <p className="text-sm text-text-muted">{t("network.requests.none")}</p>
          ) : (
            <ul data-testid="requests">
              {requests.map((r) => (
                <li
                  key={r.id}
                  className="flex flex-col gap-0.5 border-t border-border py-1.5 text-sm"
                >
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <span className="num break-all" lang="en">
                      {r.value}
                    </span>
                    <span className="text-xs text-text-muted">
                      {state.agents[r.agentId]?.name ?? r.agentId} · {t(STATUS[r.status])} ·{" "}
                      {f.ago(r.decidedAt ?? r.requestedAt, now)}
                    </span>
                    {r.kind === "domain" ? <Exfil domain={r.value} /> : null}
                  </div>
                  <p className="max-w-prose text-xs text-text-muted" lang="en">
                    {r.reason}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </DataPanel>
  );
};
