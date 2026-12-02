import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  CheckResult,
  Finding,
  GateRunner,
  ProjectJson,
  PullRequest,
  SandboxMode,
} from "@kdsah-hq/shared";
import { checkCommands } from "./commands.js";
import { cleanAll, prepareChecksClone } from "./clone.js";
import { checksEnv, runCommand } from "./exec.js";

export interface ChecksLimits {
  /** Per command (default 20 minutes). */
  commandMs: number;
  /** Per run, the checkout included (default 45 minutes). */
  runMs: number;
  /** Output kept per command (default 256 KB). */
  maxOutput: number;
  /** Output quoted in a finding (default 6,000 characters). */
  quote: number;
}

export const DEFAULT_CHECKS_LIMITS: ChecksLimits = {
  commandMs: 20 * 60_000,
  runMs: 45 * 60_000,
  maxOutput: 256 * 1024,
  quote: 6_000,
};

export interface ChecksRunnerDeps {
  /** `~/.kdsah-hq/projects/<id>/checks`. */
  cloneDir: string;
  /** The PR's author: its workspace (the commit's source) and its sandbox mode. */
  authorOf(pr: PullRequest): { workspace: string; sandboxMode: SandboxMode } | undefined;
  /** `project.json` as committed in the user's checkout (undefined: none or invalid). */
  config(): Pick<ProjectJson, "checks"> | undefined;
  limits?: Partial<ChecksLimits>;
}

const pass = (findings: Finding[] = []): CheckResult => ({
  ok: true,
  report: { verdict: "pass", findings },
});

const red = (message: string): CheckResult => ({
  ok: false,
  report: { verdict: "fail", findings: [{ severity: "high", message }] },
});

/** HQ could not run the checks: not a verdict on the PR (ADR 0029 §4). */
const couldNotRun = (error: string): CheckResult => ({
  ok: false,
  report: { verdict: "fail", findings: [] },
  error,
});

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The end of a command's output, for a finding (the start of a long log rarely says what failed). */
const tail = (output: string, chars: number): string =>
  output.length <= chars ? output.trimEnd() : `…${output.slice(output.length - chars).trimEnd()}`;

/** Read through a call, so each check sees the signal as it is now. */
const stopped = (signal: AbortSignal): boolean => signal.aborted;

const LOCKFILES = ["pnpm-lock.yaml", "yarn.lock", "package-lock.json"];

/** The lockfile's content hash, or undefined without one. */
const lockHash = (clone: string): string | undefined => {
  for (const file of LOCKFILES) {
    const path = join(clone, file);
    if (existsSync(path)) {
      return `${file}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
    }
  }
  return undefined;
};

interface DepsState {
  lock: string | undefined;
  ok: boolean;
}

/**
 * HQ's own checks for one project (§2.5, ADR 0029): the checks clone at the PR head, then install, lint,
 * typecheck, test and build in order, each bounded in time and output; the first failure stops the run.
 * One run at a time per project; a run can be aborted (a newer push, HQ stopping). An sbx author's PR is
 * not run on the host (OQ-21). HQ's own failures come back as `error`, never as a red PR.
 */
export const createChecksRunner = (deps: ChecksRunnerDeps): GateRunner => {
  const limits = { ...DEFAULT_CHECKS_LIMITS, ...deps.limits };
  const depsFile = join(dirname(deps.cloneDir), "checks-deps.json");
  const live = new Set<AbortController>();
  let queue: Promise<unknown> = Promise.resolve();

  const readDeps = (): DepsState | undefined => {
    try {
      const value: unknown = JSON.parse(readFileSync(depsFile, "utf8"));
      if (typeof value === "object" && value !== null && "ok" in value) {
        const lock = "lock" in value && typeof value.lock === "string" ? value.lock : undefined;
        return { lock, ok: value.ok === true };
      }
    } catch {
      // first run, or a damaged file: the cache is not trusted
    }
    return undefined;
  };

  const runNow = async (pr: PullRequest, signal: AbortSignal): Promise<CheckResult> => {
    const author = deps.authorOf(pr);
    if (author === undefined) {
      return couldNotRun(`PR #${String(pr.number)} has no author agent in this project`);
    }
    if (author.sandboxMode === "sbx") {
      return pass([
        {
          severity: "note",
          message:
            "HQ checks were not run: the author works in sbx, and HQ never runs its code on the host (OQ-21).",
        },
      ]);
    }
    const started = Date.now();
    await prepareChecksClone({ dir: deps.cloneDir, source: author.workspace, headSha: pr.headSha });
    if (stopped(signal)) return couldNotRun("the run was stopped before it finished");
    const lock = lockHash(deps.cloneDir);
    const previous = readDeps();
    // Dependencies left by an earlier run are a cache only when that run passed with this very
    // lockfile; otherwise they may be stale or touched by that run's code, and a red PR could look green.
    if (lock === undefined || previous === undefined || !previous.ok || previous.lock !== lock) {
      await cleanAll(deps.cloneDir);
    }
    if (stopped(signal)) return couldNotRun("the run was stopped before it finished");
    writeFileSync(depsFile, JSON.stringify({ lock, ok: false }));
    const commands = checkCommands(deps.config(), deps.cloneDir);
    if (commands.length === 0) {
      return pass([
        {
          severity: "note",
          message:
            "No checks are configured: add lint, typecheck, test or build to .kdsah-hq/project.json or package.json scripts.",
        },
      ]);
    }
    const env = checksEnv();
    for (const check of commands) {
      if (stopped(signal)) return couldNotRun(`the run was stopped before ${check.name}`);
      const left = limits.runMs - (Date.now() - started);
      if (left <= 0) {
        return red(
          `The checks took longer than ${String(Math.round(limits.runMs / 60_000))} minutes and were stopped before ${check.name}.`,
        );
      }
      const result = await runCommand(check.command, {
        cwd: deps.cloneDir,
        timeoutMs: Math.min(limits.commandMs, left),
        maxOutput: limits.maxOutput,
        env,
        signal,
      });
      const what = `${check.name} (\`${check.command}\`)`;
      if (result.aborted) return couldNotRun(`${what} was stopped before it finished`);
      if (result.timedOut) {
        return red(
          `${what} did not finish in time and was stopped.\n\n${tail(result.output, limits.quote)}`,
        );
      }
      if (result.exitCode !== 0) {
        return red(
          `${what} failed with exit code ${String(result.exitCode)}.\n\n${tail(result.output, limits.quote)}`,
        );
      }
    }
    writeFileSync(depsFile, JSON.stringify({ lock, ok: true }));
    return pass();
  };

  return {
    runChecks(pr, signal) {
      const controller = new AbortController();
      const onAbort = (): void => {
        controller.abort();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const run = queue.then(async () => {
        live.add(controller);
        try {
          if (controller.signal.aborted)
            return couldNotRun("the run was cancelled before it started");
          return await runNow(pr, controller.signal);
        } catch (error) {
          return couldNotRun(message(error));
        } finally {
          live.delete(controller);
          signal?.removeEventListener("abort", onAbort);
        }
      });
      queue = run.catch(() => undefined);
      return run;
    },
    // Gate agents are dispatched by the gate pipeline (P2-11).
    dispatch: () => undefined,
    close() {
      for (const controller of live) controller.abort();
    },
  };
};
