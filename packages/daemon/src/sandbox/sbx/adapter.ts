import { createHash } from "node:crypto";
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
/** Blocked hosts remembered per agent (oldest dropped first). */
const MAX_TRACKED_HOSTS = 1_000;

/**
 * The sandbox for an agent: `hq-<project>-<agent>`, lower-case, at most 63 characters. A name that had
 * to be changed (upper case, other characters, too long) gets a short hash of the real ids, so two
 * agents never share one sandbox (and one allowlist).
 */
export const sandboxName = (projectId: string, agentId: string): string => {
  const raw = `hq-${projectId}-${agentId}`;
  const plain = raw.toLowerCase().replaceAll(/[^a-z0-9-]/gu, "-");
  if (plain === raw && raw.length <= MAX_NAME) return raw;
  const hash = createHash("sha256").update(`${projectId}/${agentId}`).digest("hex").slice(0, 8);
  return `${plain.slice(0, MAX_NAME - hash.length - 1).replace(/-+$/u, "")}-${hash}`;
};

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

/** Multi-line variables go in base64 as `<NAME>_B64`; the hook bridge decodes them. */
const BASE64_VARS = new Set(["HQ_RESUME_PROMPT"]);
export const forEnvFile = (env: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).map(([key, value]) =>
      BASE64_VARS.has(key)
        ? [`${key}_B64`, Buffer.from(value, "utf8").toString("base64")]
        : [key, value],
    ),
  );

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

export interface BlockedHost {
  host: string;
  port?: number;
  /** Requests blocked so far (sbx sums them per host), when the log says. */
  count?: number;
}

/**
 * Blocked hosts from `sbx policy log --json` (its schema is not documented, ADR 0019): every entry that
 * names a host and says it was blocked or denied, from an array or an `{ entries | logs | items }`
 * object.
 */
export const blockedHosts = (json: string): BlockedHost[] => {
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
  const hosts: BlockedHost[] = [];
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
    const count = [entry.count, entry.requests, entry.request_count, entry.hits].find(
      (v): v is number => typeof v === "number" && Number.isFinite(v),
    );
    hosts.push({
      host,
      ...(port === undefined ? {} : { port }),
      ...(count === undefined ? {} : { count }),
    });
  }
  return hosts;
};

/**
 * The resources of a sandbox's allow rules, from `sbx policy ls <sandbox> --json` (schema not
 * documented, ADR 0019): every `resources` (a list or comma-joined) or `resource` anywhere in the
 * answer. `undefined` when the answer cannot be read — including entries that name no resource at
 * all (an unknown shape must fail closed, never read as "no rules").
 */
export const ruleResources = (json: string): Set<string> | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  const found = new Set<string>();
  let entries = 0;
  const visit = (node: unknown, depth: number): void => {
    if (depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (record(item) !== undefined) entries += 1;
        visit(item, depth + 1);
      }
      return;
    }
    const entry = record(node);
    if (entry === undefined) return;
    for (const field of [entry.resources, entry.resource]) {
      const list: unknown[] = Array.isArray(field)
        ? field
        : typeof field === "string"
          ? field.split(",")
          : [];
      for (const r of list) if (typeof r === "string" && r.trim() !== "") found.add(r.trim());
    }
    for (const child of Object.values(entry)) {
      if (typeof child === "object" && child !== null) visit(child, depth + 1);
    }
  };
  visit(value, 0);
  return entries > 0 && found.size === 0 ? undefined : found;
};

export interface SbxSandboxOptions {
  projectId: string;
  run: SbxRunner;
  /** The sbx binary for `sbx run` (the same one the runner uses). */
  binary?: string;
  /** HQ's port: the sandbox reaches it as host.docker.internal:<port> once localhost:<port> is allowed. */
  hqPort: () => number;
  allowlistFor: (agentId: string) => Allowlist;
  secrets: SecretStore;
  record: (event: HqEvent) => void;
  logger?: Logger;
}

/** The sbx CLI names agents by their CLI. */
const SBX_AGENT: Readonly<Record<Agent["cli"], string>> = {
  "claude-code": "claude",
  codex: "codex",
};

/**
 * sbx mode (§1.6, §1.7, ADR 0019): each agent runs in its own Docker Sandbox (a microVM), the hard
 * boundary. The workspace is mounted at the same path (on a Windows host at `/d/…`, ADR 0069); the network policy is deny-by-default (the
 * global `deny-all` preset) with the agent's merged allowlist plus HQ itself (`localhost:<port>`,
 * reached as `host.docker.internal`); secrets live in sbx's store and its proxy injects them, so the
 * agent never holds them.
 */
export const createSbxSandbox = (
  options: SbxSandboxOptions,
): SandboxAdapter & {
  pollBlocked(agent: Agent): Promise<number>;
} => {
  const { run, projectId } = options;
  const binary = options.binary ?? "sbx";
  const applied = new Map<string, Set<string>>();
  /** Per agent: blocked hosts already seen and their request count (a high-water mark). */
  const seen = new Map<string, Map<string, number>>();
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

  /** The allow rules HQ added to the sandbox, as sbx has them now; unreadable: fail closed. */
  const liveRules = async (name: string): Promise<Set<string>> => {
    const base = ["policy", "ls", name, "--json", "--type", "network", "--decision", "allow"];
    // Only the rules HQ added; an sbx that does not know the filter value lists them all (HQ then
    // removes any it does not want for this sandbox).
    const out = await sbx([...base, "--created-via", "added"]).catch(() => sbx(base));
    const live = ruleResources(out);
    if (live === undefined) {
      throw new HqError("INTERNAL", `HQ could not read the network rules of sandbox ${name}`, {
        fix: "Update sbx, or remove the sandbox (sbx rm) so HQ creates it again.",
      });
    }
    return live;
  };

  const applyNetwork = async (agent: Agent, allow: string[]): Promise<void> => {
    const name = nameOf(agent);
    const wanted = new Set([
      ...(allow.includes("*") ? ["**"] : allow),
      `localhost:${String(options.hqPort())}`,
    ]);
    // The sandbox and its rules outlive the daemon: after a restart HQ reads what is really there, so
    // a revoked or expired domain (or an old HQ port) never stays allowed (§1.7).
    const before = applied.get(name) ?? (await liveRules(name));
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

  /**
   * New blocked requests since the last look. The log keeps its whole history, so HQ remembers each
   * host's count and records only growth; `baseline` only remembers (before a session starts).
   */
  const readBlocked = async (agent: Agent, baseline: boolean): Promise<number> => {
    const out = await sbx(["policy", "log", nameOf(agent), "--json"]);
    const known = seen.get(agent.id) ?? new Map<string, number>();
    seen.set(agent.id, known);
    let logged = 0;
    for (const { host, port, count } of blockedHosts(out)) {
      const key = port === undefined ? host : `${host}:${String(port)}`;
      const total = count ?? 1;
      const before = known.get(key);
      if (before !== undefined && total <= before) continue;
      known.delete(key);
      known.set(key, total);
      while (known.size > MAX_TRACKED_HOSTS) known.delete(known.keys().next().value ?? "");
      if (baseline) continue;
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
  };

  return {
    mode: "sbx",

    async create(agent, workspace): Promise<SandboxHandle> {
      const name = nameOf(agent);
      if (!(await exists(name)))
        await sbx(["create", "--name", name, SBX_AGENT[agent.cli], workspace]);
      await applyNetwork(agent, allowedDomains(options.allowlistFor(agent.id)));
      await readBlocked(agent, true).catch((error: unknown) => {
        options.logger?.warn({ err: error, agentId: agent.id }, "sbx policy log unreadable");
      });
      const envPath = join(hqGitDir(workspace), "sbx.env");
      return {
        agentId: agent.id,
        mode: "sbx",
        workspace,
        // The session host runs `sbx run`; the agent's environment goes in through an owner-only file,
        // never on the command line.
        wrap: (command, env) => {
          writePrivate(envPath, envFile(forEnvFile(env)));
          return [binary, "run", "--name", name, "--env-file", envPath, "--", ...command.slice(1)];
        },
      };
    },

    applyNetwork,

    async setSecret(scope, secretName, valueRef) {
      const service = SERVICES[secretName];
      if (service === undefined) {
        throw new HqError(
          "VALIDATION_FAILED",
          `sbx injects only known services, not ${secretName}`,
          {
            fix: "Use github, openai or anthropic credentials; custom secrets arrive later.",
          },
        );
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
      seen.delete(agent.id);
    },

    // First look since HQ started (the session survived a restart): remember the history, record none.
    pollBlocked: async (agent) =>
      seen.has(agent.id) ? readBlocked(agent, false) : readBlocked(agent, true).then(() => 0),
  };
};
