import { allowedDomains, type Allowlist } from "@kdsah-hq/core";
import { gitCredentialBin, shQuote, tokenFilePath } from "@kdsah-hq/adapters-agent";
import { runGit } from "@kdsah-hq/adapters-git";
import {
  HqError,
  type Agent,
  type HqEvent,
  type Logger,
  type SandboxAdapter,
  type SandboxHandle,
} from "@kdsah-hq/shared";
import { hostAllowed, startAgentProxy, type AgentProxy } from "./proxy.js";

/** A refused host is logged at most once per agent per minute. */
const BLOCK_LOG_EVERY_MS = 60_000;

export interface LiteSandboxOptions {
  projectId: string;
  /** The agent's live allowlist (the network service, §1.7). */
  allowlistFor: (agentId: string) => Allowlist;
  /** Appends HQ's own events (the blocked-requests log). */
  record: (event: HqEvent) => void;
  /** The daemon's URL as agents reach it (the credential helper asks it). */
  hqUrl: () => string;
  nodePath?: string;
  helperPath?: string;
  now?: () => number;
  logger?: Logger;
}

/** What a Lite sandbox adds to an agent's session: its proxy, and no proxy for HQ itself. */
export type LiteHandle = SandboxHandle & { env: Record<string, string> };

/**
 * Lite mode (§1.6, §1.7, §1.13, ADR 0018): the agent runs as a local process in its workspace, with
 * - an HQ-owned HTTP(S) proxy on 127.0.0.1 — one port per agent — that allows only the agent's live
 *   allowlist and logs the rest (`network.blocked`);
 * - a git credential helper that asks HQ, per request and with the agent's own token, for the
 *   project's repository token; the user's own credential helpers are switched off in the clone.
 * Best effort by design: the hooks and the proxy are the boundary; sbx is the hard one.
 */
export const createLiteSandbox = (
  options: LiteSandboxOptions,
): SandboxAdapter & {
  create(agent: Agent, workspace: string): Promise<LiteHandle>;
} => {
  const proxies = new Map<string, AgentProxy>();
  const lastLogged = new Map<string, number>();
  const now = options.now ?? Date.now;

  const blocked = (agentId: string, host: string, port: number | undefined): void => {
    const key = `${agentId}\u0000${host}`;
    const last = lastLogged.get(key);
    if (last !== undefined && now() - last < BLOCK_LOG_EVERY_MS) return;
    lastLogged.set(key, now());
    try {
      options.record({
        type: "network.blocked",
        agentId: agentId as never,
        host: host.slice(0, 253),
        ...(port === undefined ? {} : { port }),
        via: "proxy",
      });
    } catch (error) {
      options.logger?.warn({ err: error, agentId, host }, "could not record a blocked request");
    }
  };

  /** Points git at HQ's credential helper only (an empty value resets the user's own helpers). */
  const installCredentialHelper = async (workspace: string): Promise<void> => {
    const helper = [
      options.nodePath ?? process.execPath,
      options.helperPath ?? gitCredentialBin(),
      options.hqUrl(),
      tokenFilePath(workspace),
    ]
      .map(shQuote)
      .join(" ");
    await runGit(["config", "--local", "--unset-all", "credential.helper"], {
      cwd: workspace,
    }).catch(
      () => undefined, // none set yet
    );
    await runGit(["config", "--local", "--add", "credential.helper", ""], { cwd: workspace });
    await runGit(["config", "--local", "--add", "credential.helper", `!${helper}`], {
      cwd: workspace,
    });
    await runGit(["config", "--local", "credential.useHttpPath", "true"], { cwd: workspace });
  };

  return {
    mode: "lite",

    async create(agent, workspace) {
      await proxies.get(agent.id)?.close();
      const proxy = await startAgentProxy({
        allows: (host) => hostAllowed(host, allowedDomains(options.allowlistFor(agent.id))),
        onBlocked: (host, port) => {
          blocked(agent.id, host, port);
        },
      });
      proxies.set(agent.id, proxy);
      await installCredentialHelper(workspace);
      const url = `http://127.0.0.1:${String(proxy.port)}`;
      return {
        agentId: agent.id,
        mode: "lite",
        workspace,
        env: {
          HTTP_PROXY: url,
          HTTPS_PROXY: url,
          http_proxy: url,
          https_proxy: url,
          // HQ itself (hooks, Team MCP) is reached directly.
          NO_PROXY: "127.0.0.1,localhost,::1",
          no_proxy: "127.0.0.1,localhost,::1",
        },
      };
    },

    // The proxy reads the live allowlist on every request, so a grant or an expiry applies at once.
    applyNetwork: () => Promise.resolve(),

    setSecret: () =>
      Promise.reject(
        new HqError("CONFLICT", "Lite mode does not hand secrets to agents", {
          fix: "Use sbx mode for work that needs secrets; Lite gets only the git credential helper.",
        }),
      ),

    async stop(agent) {
      await proxies.get(agent.id)?.close();
      proxies.delete(agent.id);
    },

    async destroy(agent) {
      await proxies.get(agent.id)?.close();
      proxies.delete(agent.id);
    },
  };
};
