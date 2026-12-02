import { join } from "node:path";
import { allowedDomains, type Allowlist } from "@kdsah-hq/core";
import { hqGitDir, writePrivate } from "@kdsah-hq/adapters-agent";
import {
  HqError,
  type Agent,
  type HqEvent,
  type Logger,
  type SandboxAdapter,
  type SandboxHandle,
  type SecretStore,
} from "@kdsah-hq/shared";
import type { SbxRunner } from "./runner.js";

/** sbx sandbox names: 2–63 characters. */
const MAX_NAME = 63;
/** Secrets the sbx proxy injects for a known service (by HQ's secret name). */
const SERVICES: Readonly<Record<string, string>> = {
  github: "github",
  GITHUB_TOKEN: "github",
  GH_TOKEN: "github",
  openai: "openai",
  OPENAI_API_KEY: "openai",
  anthropic: "anthropic",
  ANTHROPIC_API_KEY: "anthropic",
};
const BLOCK_LOG_EVERY_MS = 60_000;

/** The sandbox for an agent: `hq-<project>-<agent>`, lower-case, at most 63 characters. */
export const sandboxName = (projectId: string, agentId: string): string =>
  `hq-${projectId}-${agentId}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]/gu, "-")
    .slice(0, MAX_NAME)
    .replace(/-+$/u, "");

/** One `KEY=value` line per variable; a newline in a value would add a variable. */
export const envFile = (env: Record<string, string>): string => {
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || /[\r\n]/u.test(value)) {
      throw new HqError("VALIDATION_FAILED", `Session variable ${key} cannot be passed to sbx`);
    }
  }
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

/**
 * Blocked hosts from `sbx policy log --json` (its schema is not documented, ADR 0019): every entry that
 * names a host and says it was blocked or denied, from an array or an `{ entries | logs | items }`
 * object.
 */
export const blockedHosts = (json: string): { host: string; port?: number }[] => {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  const container = record(value);
  const list = Array.isArray(value)
    ? value
    : ([container?.entries, container?.logs, container?.items].find(Array.isArray) ?? []);
  const hosts: { host: string; port?: number }[] = [];
  for (const raw of list as unknown[]) {
    const entry = record(raw);
    if (entry === undefined) continue;
    const verdict = [entry.decision, entry.action, entry.result, entry.status, entry.verdict]
      .filter((v): v is string => typeof v === "string")
      .join(" ")
      .toLowerCase();
    if (!/block|deny|denied|reject/u.test(verdict) && entry.blocked !== true) continue;
    const named = [entry.host, entry.resource, entry.domain, entry.target].find(
      (v): v is string => typeof v === "string" && v !== "",
    );
    if (named === undefined) continue;
    const match = /^(.*?)(?::(\d{1,5}))?$/u.exec(named);
    const host = (match?.[1] ?? named).toLowerCase();
    const port = match?.[2] === undefined ? undefined : Number(match[2]);
    hosts.push(port === undefined ? { host } : { host, port });
  }
  return hosts;
};

export interface SbxSandboxOptions {
  projectId: string;
  run: SbxRunner;
  /** HQ's port: the sandbox reaches it as host.docker.internal:<port> once localhost:<port> is allowed. */
  hqPort: () => number;
  allowlistFor: (agentId: string) => Allowlist;
  secrets: SecretStore;
  record: (event: HqEvent) => void;
  now?: () => number;
  logger?: Logger;
}

/** The sbx CLI names agents by their CLI. */
const SBX_AGENT: Readonly<Record<Agent["cli"], string>> = {
  "claude-code": "claude",
  codex: "codex",
};

/**
 * sbx mode (§1.6, §1.7, ADR 0019): each agent runs in its own Docker Sandbox (a microVM), the hard
 * boundary. The workspace is mounted at the same path; the network policy is deny-by-default with the
 * agent's merged allowlist plus HQ itself (`localhost:<port>`, reached as `host.docker.internal`);
 * secrets live in sbx's store and its proxy injects them, so the agent never holds them.
 */
export const createSbxSandbox = (
  options: SbxSandboxOptions,
): SandboxAdapter & {
  pollBlocked(agent: Agent): Promise<number>;
} => {
  const { run, projectId } = options;
  const applied = new Map<string, Set<string>>();
  const lastLogged = new Map<string, number>();
  const now = options.now ?? Date.now;
  const nameOf = (agent: Agent): string => sandboxName(projectId, agent.id);

  const sbx = async (args: string[], input?: string): Promise<string> => {
    const result = await run(args, input === undefined ? {} : { input });
    if (result.code !== 0) {
      throw new HqError(
        "INTERNAL",
        `sbx ${args[0] ?? ""} failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }
    return result.stdout;
  };

  const exists = async (name: string): Promise<boolean> => {
    const out = await sbx(["ls", "--json"]);
    let value: unknown;
    try {
      value = JSON.parse(out);
    } catch {
      return false;
    }
    const list = Array.isArray(value)
      ? value
      : ((record(value)?.sandboxes as unknown[] | undefined) ?? []);
    return list.some((raw) => {
      const entry = record(raw);
      return entry?.name === name || entry?.sandbox === name || entry?.SANDBOX === name;
    });
  };

  const applyNetwork = async (agent: Agent, allow: string[]): Promise<void> => {
    const name = nameOf(agent);
    const wanted = new Set([
      ...(allow.includes("*") ? ["**"] : allow),
      `localhost:${String(options.hqPort())}`,
    ]);
    const before = applied.get(name) ?? new Set<string>();
    const added = [...wanted].filter((r) => !before.has(r));
    if (added.length > 0) {
      await sbx(["policy", "allow", "network", "--sandbox", name, added.join(",")]);
    }
    for (const resource of before) {
      if (!wanted.has(resource)) {
        await sbx(["policy", "rm", "network", "--sandbox", name, "--resource", resource]);
      }
    }
    applied.set(name, wanted);
  };

  return {
    mode: "sbx",

    async create(agent, workspace): Promise<SandboxHandle> {
      const name = nameOf(agent);
      if (!(await exists(name)))
        await sbx(["create", "--name", name, SBX_AGENT[agent.cli], workspace]);
      await applyNetwork(agent, allowedDomains(options.allowlistFor(agent.id)));
      const envPath = join(hqGitDir(workspace), "sbx.env");
      return {
        agentId: agent.id,
        mode: "sbx",
        workspace,
        // The session host runs `sbx run`; the agent's environment goes in through an owner-only file,
        // never on the command line.
        wrap: (command, env) => {
          writePrivate(envPath, envFile(env));
          return ["sbx", "run", "--name", name, "--env-file", envPath, "--", ...command.slice(1)];
        },
      };
    },

    applyNetwork,

    async setSecret(scope, secretName, valueRef) {
      const service = SERVICES[secretName];
      if (service === undefined) {
        throw new HqError("CONFLICT", `sbx injects only known services, not ${secretName}`, {
          fix: "Use github, openai or anthropic credentials; custom secrets arrive later.",
        });
      }
      const value = await options.secrets.get(valueRef);
      if (value === undefined)
        throw new HqError("NOT_FOUND", `Secret ${secretName} is not in the keychain`);
      const sandbox =
        scope === "global" ? [] : ["--sandbox", sandboxName(projectId, scope.agentId)];
      // The value goes on stdin: never in argv, where other processes could read it.
      await sbx(["secret", "set", service, ...sandbox], value);
    },

    async stop(agent) {
      await sbx(["stop", nameOf(agent)]);
    },

    async destroy(agent) {
      await sbx(["rm", nameOf(agent)]);
      applied.delete(nameOf(agent));
    },

    async pollBlocked(agent) {
      const out = await sbx(["policy", "log", nameOf(agent), "--json"]);
      let logged = 0;
      for (const { host, port } of blockedHosts(out)) {
        const key = `${agent.id}\u0000${host}`;
        const last = lastLogged.get(key);
        if (last !== undefined && now() - last < BLOCK_LOG_EVERY_MS) continue;
        lastLogged.set(key, now());
        options.record({
          type: "network.blocked",
          agentId: agent.id,
          host: host.slice(0, 253),
          ...(port === undefined ? {} : { port }),
          via: "sbx",
        });
        logged += 1;
      }
      return logged;
    },
  };
};
