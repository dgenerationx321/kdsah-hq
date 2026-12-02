import type {
  CheckResult,
  Finding,
  GateRunner,
  ProjectJson,
  PullRequest,
  SandboxMode,
} from "@kdsah-hq/shared";
import { checkCommands } from "./commands.js";
import { prepareChecksClone } from "./clone.js";
import { checksEnv, runCommand } from "./exec.js";

export interface ChecksLimits {
  /** Per command (default 20 minutes). */
  commandMs: number;
  /** Per run (default 45 minutes). */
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

const fail = (message: string): CheckResult => ({
  ok: false,
  report: { verdict: "fail", findings: [{ severity: "high", message }] },
});

/** The end of a command's output, for a finding (the start of a long log rarely says what failed). */
const tail = (output: string, chars: number): string =>
  output.length <= chars ? output.trimEnd() : `…${output.slice(output.length - chars).trimEnd()}`;

/**
 * HQ's own checks for one project (§2.5, ADR 0029): the checks clone at the PR head, then install, lint,
 * typecheck, test and build in order, each bounded in time and output; the first failure stops the run.
 * One run at a time per project. An sbx author's PR is not run on the host (OQ-21).
 */
export const createChecksRunner = (deps: ChecksRunnerDeps): GateRunner => {
  const limits = { ...DEFAULT_CHECKS_LIMITS, ...deps.limits };
  let queue: Promise<unknown> = Promise.resolve();

  const runNow = async (pr: PullRequest): Promise<CheckResult> => {
    const author = deps.authorOf(pr);
    if (author === undefined) {
      return fail(
        `HQ could not run the checks: PR #${String(pr.number)} has no author agent here.`,
      );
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
    try {
      await prepareChecksClone({
        dir: deps.cloneDir,
        source: author.workspace,
        headSha: pr.headSha,
      });
    } catch (error) {
      return fail(
        `HQ could not check out PR #${String(pr.number)} at ${pr.headSha.slice(0, 12)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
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
    const started = Date.now();
    const env = checksEnv();
    for (const check of commands) {
      const left = limits.runMs - (Date.now() - started);
      if (left <= 0) {
        return fail(
          `The checks took longer than ${String(Math.round(limits.runMs / 60_000))} minutes and were stopped before ${check.name}.`,
        );
      }
      const result = await runCommand(check.command, {
        cwd: deps.cloneDir,
        timeoutMs: Math.min(limits.commandMs, left),
        maxOutput: limits.maxOutput,
        env,
      });
      if (result.timedOut) {
        return fail(
          `${check.name} (\`${check.command}\`) did not finish in time and was stopped.\n\n${tail(result.output, limits.quote)}`,
        );
      }
      if (result.exitCode !== 0) {
        return fail(
          `${check.name} (\`${check.command}\`) failed with exit code ${String(result.exitCode)}.\n\n${tail(result.output, limits.quote)}`,
        );
      }
    }
    return pass();
  };

  return {
    runChecks(pr) {
      const run = queue.then(
        () => runNow(pr),
        () => runNow(pr),
      );
      queue = run.catch(() => undefined);
      return run;
    },
    // Gate agents are dispatched by the gate pipeline (P2-11).
    dispatch: () => undefined,
  };
};
