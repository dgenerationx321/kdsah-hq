import { readFileSync } from "node:fs";
import { join } from "node:path";
import { allowedDomains, type Allowlist } from "@kdsah-hq/core";
import {
  gitCredentialBin,
  hqGitDir,
  shQuote,
  tokenFilePath,
  writePrivate,
} from "@kdsah-hq/adapters-agent";
import { runGit } from "@kdsah-hq/adapters-git";
import {
  HqError,
  type Agent,
  type AgentId,
  type HqEvent,
  type Logger,
  type SandboxAdapter,
  type SandboxHandle,
} from "@kdsah-hq/shared";
import { hostAllowed, startAgentProxy, type AgentProxy } from "./proxy.js";

/** A refused host is logged at most once per agent per minute. */
const BLOCK_LOG_EVERY_MS = 60_000;
const MAX_LOGS_PER_MINUTE = 20;
/** Where the agent's proxy port is recorded, to reopen it for a session that outlived the daemon. */
const PORT_FILE = "proxy-port";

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
  /** Per agent: when each host was last logged, and how many entries this minute (a cap). */
  const logs = new Map<
    string,
    { hosts: Map<string, number>; windowStart: number; count: number }
  >();
  const now = options.now ?? Date.now;

  const blocked = (agentId: AgentId, host: string, port: number | undefined): void => {
    const at = now();
    const log = logs.get(agentId) ?? {
      hosts: new Map<string, number>(),
      windowStart: at,
      count: 0,
    };
    logs.set(agentId, log);
    if (at - log.windowStart >= BLOCK_LOG_EVERY_MS) {
      log.windowStart = at;
      log.count = 0;
      for (const [h, t] of log.hosts) if (at - t >= BLOCK_LOG_EVERY_MS) log.hosts.delete(h);
    }
    const last = log.hosts.get(host);
    if (last !== undefined && at - last < BLOCK_LOG_EVERY_MS) return;
    // At most MAX_LOGS_PER_MINUTE entries per agent: an agent cycling random hosts cannot flood the log.
    if (log.count >= MAX_LOGS_PER_MINUTE) return;
    log.count += 1;
    log.hosts.set(host, at);
    try {
      options.record({
        type: "network.blocked",
        agentId,
        host: host.slice(0, 253),
        ...(port === undefined ? {} : { port }),
        via: "proxy",
      });
    } catch (error) {
      options.logger?.warn({ err: error, agentId, host }, "could not record a blocked request");
    }
  };

  const openProxy = (agent: Agent, port?: number): Promise<AgentProxy> =>
    startAgentProxy(
      {
        allows: (host) => hostAllowed(host, allowedDomains(options.allowlistFor(agent.id))),
        onBlocked: (host, blockedPort) => {
          blocked(agent.id, host, blockedPort);
        },
      },
      port,
    );

  const closeProxy = async (agentId: string): Promise<void> => {
    await proxies.get(agentId)?.close();
    proxies.delete(agentId);
    logs.delete(agentId);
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
      const proxy = await openProxy(agent);
      proxies.set(agent.id, proxy);
      writePrivate(join(hqGitDir(workspace), PORT_FILE), String(proxy.port));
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
          // A refused credential must fail git at once, never leave it waiting at a prompt.
          GIT_TERMINAL_PROMPT: "0",
        },
      };
    },

    /** A session that outlived the daemon still points at its old port: reopen exactly that one. */
    async reattach(agent, workspace) {
      let port: number;
      try {
        port = Number(readFileSync(join(hqGitDir(workspace), PORT_FILE), "utf8").trim());
      } catch {
        return false;
      }
      if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;
      await proxies.get(agent.id)?.close();
      try {
        proxies.set(agent.id, await openProxy(agent, port));
        return true;
      } catch {
        return false; // the port was taken meanwhile: the session must restart with a new one
      }
    },

    // The proxy reads the live allowlist on every request, so a grant or an expiry applies at once.
    applyNetwork: () => Promise.resolve(),

    setSecret: () =>
      Promise.reject(
        new HqError("CONFLICT", "Lite mode does not hand secrets to agents", {
          fix: "Use sbx mode for work that needs secrets; Lite gets only the git credential helper.",
        }),
      ),

    stop: (agent) => closeProxy(agent.id),

    destroy: (agent) => closeProxy(agent.id),
  };
};
