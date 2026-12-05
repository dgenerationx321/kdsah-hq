import { availableParallelism, release, totalmem } from "node:os";
import { tmuxVersionOk } from "@kdsah-hq/adapters-agent";
import { isHqError, type SecretRef, type SetupCheck, type SetupReport } from "@kdsah-hq/shared";
import { createSecretRegistry } from "../log/secret-registry.js";
import { createKeychainSecretStore } from "../secrets/keychain.js";
import { compareVersions } from "../lifecycle/version.js";
import { systemExec, type Exec } from "./exec.js";
import { INSTALL, type SetupOs } from "./install-commands.js";

export const MIN_NODE_VERSION = "22.12.0";
/** git 2.31 reads config from the environment (`GIT_CONFIG_COUNT`): HQ's own clone and push use it (ADR 0064). */
export const MIN_GIT_VERSION = "2.31.0";

/** Everything the checks read about the machine, injectable so each OS can be tested anywhere. */
export interface CheckEnv {
  platform: NodeJS.Platform;
  release: string;
  totalMemBytes: number;
  cpus: number;
  nodeVersion: string;
  exec: Exec;
  /**
   * Whether the OS keychain answers: `undefined` when it does, else HQ's plain reason (and fix).
   * Absent: not checked (tests of other tools).
   */
  keychain?: () => Promise<{ message: string; fix?: string } | undefined>;
}

/** Asks the keychain for an entry that never exists: no prompt, and a locked or missing store says so. */
const probeKeychain = async (): Promise<{ message: string; fix?: string } | undefined> => {
  try {
    await createKeychainSecretStore({ registry: createSecretRegistry() }).has(
      "setup-probe" as SecretRef,
    );
    return undefined;
  } catch (error) {
    if (isHqError(error)) {
      return { message: error.message, ...(error.fix === undefined ? {} : { fix: error.fix }) };
    }
    return { message: String(error) };
  }
};

export const systemCheckEnv = (): CheckEnv => ({
  platform: process.platform,
  release: release(),
  totalMemBytes: totalmem(),
  cpus: availableParallelism(),
  nodeVersion: process.versions.node,
  exec: systemExec,
  // Skippable for machines that keep no tokens here (sbx-only servers) and for test runs, which must
  // never touch the real keychain.
  ...(process.env.KDSAH_HQ_KEYCHAIN_CHECK === "skip" ? {} : { keychain: probeKeychain }),
});

/**
 * Suggested maximum concurrent agents (§1.17 step 1, OQ-9): one CPU left for the system and the
 * daemon, about 2 GB of RAM per agent after 4 GB for everything else; never below 1.
 */
export const suggestedMaxAgents = (cpus: number, ramGb: number): number =>
  Math.max(1, Math.min(cpus - 1, Math.floor((ramGb - 4) / 2)));

const osOf = (platform: NodeJS.Platform): SetupOs =>
  platform === "darwin" ? "macos" : platform === "win32" ? "windows" : "linux";

const versionIn = (text: string): string | undefined => /\d+\.\d+(?:\.\d+)?/.exec(text)?.[0];

const probe = async (exec: Exec, command: string, args: string[]) => {
  const result = await exec(command, args);
  return result.ok ? (versionIn(result.stdout) ?? "unknown") : undefined;
};

const withFix = (check: SetupCheck, fix: string | undefined): SetupCheck =>
  check.status === "ok" || check.status === "skipped" || fix === undefined
    ? check
    : { ...check, fix };

/** Runs every §1.17 prerequisite check for this machine. */
export const runSetupChecks = async (env: CheckEnv = systemCheckEnv()): Promise<SetupReport> => {
  const os = osOf(env.platform);
  const ramGb = Math.round((env.totalMemBytes / 1024 ** 3) * 10) / 10;

  const nodeOk = compareVersions(env.nodeVersion, MIN_NODE_VERSION) >= 0;
  const node = withFix(
    {
      id: "node",
      label: `Node.js ${MIN_NODE_VERSION} or newer`,
      status: nodeOk ? "ok" : "outdated",
      required: true,
      version: env.nodeVersion,
      explain: "Runs KDSah-HQ itself.",
    },
    INSTALL.node[os],
  );

  const gitVersion = await probe(env.exec, "git", ["--version"]);
  const gitOk =
    gitVersion !== undefined &&
    (gitVersion === "unknown" || compareVersions(gitVersion, MIN_GIT_VERSION) >= 0);
  const git = withFix(
    {
      id: "git",
      label: `git ${MIN_GIT_VERSION.replace(/\.0$/u, "")} or newer`,
      status: gitVersion === undefined ? "missing" : gitOk ? "ok" : "outdated",
      required: true,
      ...(gitVersion === undefined ? {} : { version: gitVersion }),
      explain: "Keeps every agent's work in branches and pull requests.",
    },
    INSTALL.git[os],
  );

  const ghVersion = await probe(env.exec, "gh", ["--version"]);
  const glabVersion =
    ghVersion === undefined ? await probe(env.exec, "glab", ["--version"]) : undefined;
  const providerVersion = ghVersion ?? glabVersion;
  const gh = withFix(
    {
      id: "gh-or-glab",
      label: "GitHub CLI (gh) or GitLab CLI (glab)",
      status: providerVersion === undefined ? "missing" : "ok",
      // HQ talks to GitHub and GitLab over their APIs itself (ADR 0020, ADR 0021).
      required: false,
      ...(providerVersion === undefined ? {} : { version: providerVersion }),
      explain:
        "Optional: handy for looking at the repository yourself; KDSah-HQ talks to GitHub and GitLab directly.",
    },
    INSTALL.gh[os],
  );

  const tmuxRun = os === "windows" ? undefined : await env.exec("tmux", ["-V"]);
  const tmuxVersion = tmuxRun?.ok === true ? (versionIn(tmuxRun.stdout) ?? "unknown") : undefined;
  const tmuxNew = tmuxRun?.ok === true && tmuxVersionOk(tmuxRun.stdout);
  const tmux: SetupCheck =
    os === "windows"
      ? {
          id: "tmux",
          label: "tmux",
          status: "skipped",
          required: false,
          explain:
            "Not used on Windows; agents stop when the daemon stops (experimental platform).",
        }
      : withFix(
          {
            id: "tmux",
            label: "tmux 3.2 or newer",
            status: tmuxVersion === undefined ? "missing" : tmuxNew ? "ok" : "outdated",
            required: true,
            ...(tmuxVersion === undefined ? {} : { version: tmuxVersion }),
            explain: "Keeps agent terminals running even if the daemon restarts.",
          },
          INSTALL.tmux[os],
        );

  const sbxVersion = await probe(env.exec, "sbx", ["--version"]);
  const sbx = withFix(
    {
      id: "sbx",
      label: "Docker Sandboxes (sbx), optional",
      status: sbxVersion === undefined ? "missing" : "ok",
      required: false,
      ...(sbxVersion === undefined ? {} : { version: sbxVersion }),
      explain: "Optional: runs each agent in its own isolated sandbox instead of Lite mode.",
    },
    INSTALL.sbx[os],
  );

  const keychainProblem = env.keychain === undefined ? undefined : await env.keychain();
  const keychain: SetupCheck = {
    id: "keychain",
    label: "OS keychain",
    status:
      env.keychain === undefined ? "skipped" : keychainProblem === undefined ? "ok" : "missing",
    required: env.keychain !== undefined,
    explain:
      keychainProblem === undefined
        ? "Keeps your tokens safe; KDSah-HQ never writes them to files."
        : `Keeps your tokens safe, but it did not answer: ${keychainProblem.message.replace(/\.?$/u, ".")}`,
    ...(keychainProblem?.fix === undefined ? {} : { fix: keychainProblem.fix }),
  };

  const checks = [node, git, gh, tmux, sbx, keychain];
  return {
    machine: {
      os,
      release: env.release,
      ramGb,
      cpus: env.cpus,
      suggestedMaxAgents: suggestedMaxAgents(env.cpus, ramGb),
    },
    checks,
    ok: checks.every((check) => !check.required || check.status === "ok"),
  };
};
