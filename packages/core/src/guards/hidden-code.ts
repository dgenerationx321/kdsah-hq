import {
  ALLOW,
  deny,
  isInsideWorkspace,
  PROTECTED,
  type GuardContext,
  type GuardDecision,
} from "./checks.js";
import { inToolDir } from "./env-policy.js";
import { gitInvocation } from "./git.js";
import { absolutePath } from "./paths.js";
import type { SimpleCommand } from "./shell.js";
import {
  INTERPRETERS,
  NET_PROGS,
  nonFlags,
  READ_PROGS,
  sedArgs,
  SHELLS,
  writesOf,
} from "./shell-effects.js";

/** Commands that would run code HQ cannot read first (ADR 0009). */

/** sed commands that write files (`w`, `W`) or run programs (`e`), and `s///w` / `s///e` flags. */
const SED_ESCAPE =
  /(^|[;{}\n])\s*([0-9$,/^~!]+\s*)?[wWe](\s|$)|s(.)(?:\\.|(?!\4).)*\4(?:\\.|(?!\4).)*\4[gpiImM0-9]*[we]/;

const WRITE_WORDS =
  /open|write|unlink|rm|rename|copy|mkdir|chmod|symlink|appendFile|WriteAll|>|truncate/;

/** Inline code for an interpreter must not change HQ's files or reach HQ's folder. */
const checkInlineCode = (cmd: SimpleCommand, prog: string): GuardDecision => {
  if (!INTERPRETERS.has(prog)) return ALLOW;
  const code = [...cmd.argv.slice(1), ...cmd.stdin].join("\n");
  const touches = PROTECTED.some((p) =>
    new RegExp(`${p.replace(/\./g, "\\.")}([/'"\\\\]|$)`).test(code),
  );
  if (touches && WRITE_WORDS.test(code)) {
    return deny(
      "protected-config",
      "This code would change files HQ manages (.git, .claude, .codex, .mcp.json)",
    );
  }
  if (code.includes(".kdsah-hq")) return deny("hq-home", "This code would touch HQ's own folder");
  return ALLOW;
};

const usesXargsUnsafely = (cmd: SimpleCommand, prog: string): boolean =>
  cmd.unknownArgs &&
  (READ_PROGS.has(prog) ||
    NET_PROGS.has(prog) ||
    gitInvocation(cmd) !== undefined ||
    writesOf(cmd, prog).length > 0 ||
    prog === "rm");

/** What runs code HQ cannot see: stdin shells, REPLs, scripts outside the workspace, patches, sed `e`. */
export const checkHiddenCode = (
  cmd: SimpleCommand,
  prog: string,
  ctx: GuardContext,
  cwds: readonly string[],
): GuardDecision => {
  if (cmd.readsScriptFromStdin) {
    return deny(
      "unparsed-command",
      "A shell reading commands from its input cannot be checked; run the commands directly",
    );
  }
  if (
    (SHELLS.has(prog) || INTERPRETERS.has(prog)) &&
    cmd.argv.length === 1 &&
    cmd.stdin.length === 0
  ) {
    return deny(
      "unparsed-command",
      `An interactive ${prog} cannot be checked; run a command or a script instead`,
    );
  }
  if (usesXargsUnsafely(cmd, prog)) {
    return deny(
      "unparsed-command",
      "HQ cannot see the arguments xargs adds; use grep -r or find -exec instead",
    );
  }
  if (prog === "patch") {
    return deny(
      "unparsed-command",
      "HQ cannot see which files a patch file changes; edit the files directly",
    );
  }
  const runsScript =
    (SHELLS.has(prog) &&
      cmd.argv.length > 1 &&
      !cmd.argv.some((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a))) ||
    prog === "source" ||
    prog === ".";
  if (runsScript) {
    // Like an npm script: only from the agent's workspace, or a tool's setup script (nvm, cargo…).
    const script = nonFlags(cmd.argv.slice(1))[0];
    const ok =
      script !== undefined &&
      cwds.every((cwd) => {
        const abs = absolutePath(script, cwd, ctx.paths);
        return abs !== undefined && (isInsideWorkspace(abs, "/", ctx) || inToolDir(abs, ctx));
      });
    if (!ok) {
      return deny(
        "unparsed-command",
        `HQ cannot check a script outside your workspace (${script ?? "no script given"})`,
      );
    }
  }
  if (prog === "sed" && sedArgs(prog, cmd.argv.slice(1)).scripts.some((s) => SED_ESCAPE.test(s))) {
    return deny(
      "unparsed-command",
      "This sed script writes files or runs commands (w, e); use plain edits",
    );
  }
  return checkInlineCode(cmd, prog);
};
