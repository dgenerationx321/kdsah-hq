import { availableParallelism, release, totalmem } from "node:os";
import type { SetupCheck, SetupReport } from "@kdsah-hq/shared";
import { compareVersions } from "../lifecycle/version.js";
import { systemExec, type Exec } from "./exec.js";
import { INSTALL, type SetupOs } from "./install-commands.js";

export const MIN_NODE_VERSION = "22.12.0";

/** Everything the checks read about the machine, injectable so each OS can be tested anywhere. */
export interface CheckEnv {
  platform: NodeJS.Platform;
  release: string;
  totalMemBytes: number;
  cpus: number;
  nodeVersion: string;
  exec: Exec;
}

export const systemCheckEnv = (): CheckEnv => ({
  platform: process.platform,
  release: release(),
  totalMemBytes: totalmem(),
  cpus: availableParallelism(),
  nodeVersion: process.versions.node,
  exec: systemExec,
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
  const git = withFix(
    {
      id: "git",
      label: "git",
      status: gitVersion === undefined ? "missing" : "ok",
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
      required: true,
      ...(providerVersion === undefined ? {} : { version: providerVersion }),
      explain: "Lets KDSah-HQ open and merge pull requests on GitHub, or merge requests on GitLab.",
    },
    INSTALL.gh[os],
  );

  const tmuxVersion = os === "windows" ? undefined : await probe(env.exec, "tmux", ["-V"]);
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
            label: "tmux",
            status: tmuxVersion === undefined ? "missing" : "ok",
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

  const checks = [node, git, gh, tmux, sbx];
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
