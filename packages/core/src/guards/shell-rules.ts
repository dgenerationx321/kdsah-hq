import {
  ALLOW,
  checkGlob,
  checkRead,
  checkRecursiveRoot,
  checkWrite,
  deny,
  firstDeny,
  isInsideWorkspace,
  PROTECTED,
  type GuardContext,
  type GuardDecision,
} from "./checks.js";
import { checkGit, switchesBranch, type GitState } from "./git.js";
import { absolutePath } from "./paths.js";
import { parseShell, ShellParseError, type SimpleCommand } from "./shell.js";
import {
  DANGEROUS_ENV,
  DECLARERS,
  INTERPRETERS,
  LITE_DENY,
  namedOf,
  NET_PROGS,
  NET_REDIRECT_FLAGS,
  nonFlags,
  PKG_PROGS,
  programOf,
  READ_PROGS,
  recursiveRoots,
  SHELLS,
  writesOf,
} from "./shell-effects.js";
import { checkUrl } from "./url-check.js";
import { patchPaths } from "./tool-call.js";

/** Inline code for an interpreter must not reach HQ's files or the hooks it generates. */
const checkInlineCode = (cmd: SimpleCommand, prog: string): GuardDecision => {
  if (!INTERPRETERS.has(prog)) return ALLOW;
  const code = [...cmd.argv.slice(1), ...cmd.stdin].join("\n");
  if (
    PROTECTED.some(
      (p) => code.includes(`${p}/`) || code.includes(`${p}"`) || code.includes(`${p}'`),
    )
  ) {
    return deny(
      "protected-config",
      "This code would touch files HQ manages (.git, .claude, .codex, .mcp.json)",
    );
  }
  if (code.includes(".kdsah-hq")) {
    return deny("hq-home", "This code would touch HQ's own folder");
  }
  return ALLOW;
};

interface Walk {
  cwd: string;
  git: GitState;
}

const checkCommand = (cmd: SimpleCommand, ctx: GuardContext, walk: Walk): GuardDecision => {
  const prog = programOf(cmd, ctx);
  const env = cmd.assignments.find((a) => DANGEROUS_ENV.test(a.split("=")[0] ?? ""));
  if (env !== undefined) {
    return deny(
      "env-override",
      `Setting ${env.split("=")[0] ?? ""} changes what commands really do; it is not allowed`,
    );
  }
  if (DECLARERS.has(prog)) {
    const bad = cmd.argv
      .slice(1)
      .find((a) => DANGEROUS_ENV.test(a.split("=")[0] ?? "") || prog === "alias");
    if (bad !== undefined) {
      return deny(
        "env-override",
        `${prog} ${bad.split("=")[0] ?? ""} changes what later commands do; it is not allowed`,
      );
    }
  }
  if (cmd.readsScriptFromStdin) {
    return deny(
      "unparsed-command",
      "A shell reading commands from its input cannot be checked; run the commands directly",
    );
  }
  const git = checkGit(cmd, walk.git);
  if (git !== undefined) return deny(git.rule, git.reason);
  if (ctx.sandbox === "lite") {
    const banned = [...cmd.wrappers, prog].find((p) => LITE_DENY.has(p));
    if (banned !== undefined)
      return deny("lite-denylist", `${banned} is not allowed for agents in Lite mode`);
  }
  // A script file runs code HQ cannot see: allowed only from the agent's own workspace (like npm scripts).
  if (
    (SHELLS.has(prog) &&
      cmd.argv.length > 1 &&
      !cmd.argv.some((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a))) ||
    prog === "source" ||
    prog === "."
  ) {
    const script = nonFlags(cmd.argv.slice(1))[0];
    if (script === undefined || !isInsideWorkspace(script, walk.cwd, ctx)) {
      return deny(
        "unparsed-command",
        `HQ cannot check a script outside your workspace (${script ?? "no script given"})`,
      );
    }
  }
  if (prog === "apply_patch" || prog === "applypatch") {
    const patch = cmd.argv[1] ?? cmd.stdin[0] ?? "";
    const paths = patchPaths(patch);
    if (paths.length === 0)
      return deny("unparsed-command", "HQ could not tell which files this patch changes");
    const d = firstDeny(paths.map((p) => checkWrite(p, walk.cwd, ctx, false)));
    if (d.decision === "deny") return d;
  }
  const inline = checkInlineCode(cmd, prog);
  if (inline.decision === "deny") return inline;

  const written = writesOf(cmd, prog);
  const writes = firstDeny(written.map((p) => checkWrite(p, walk.cwd, ctx, true)));
  if (writes.decision === "deny") return writes;

  const strict = READ_PROGS.has(prog);
  const reads = firstDeny(
    namedOf(cmd)
      .filter((x) => !written.includes(x) && !cmd.globs.includes(x))
      .map((x) => checkRead(x, walk.cwd, ctx, strict)),
  );
  if (reads.decision === "deny") return reads;
  const globs = firstDeny(cmd.globs.map((g) => checkGlob(g, walk.cwd, ctx)));
  if (globs.decision === "deny") return globs;

  const roots = recursiveRoots(cmd, prog);
  if (roots !== undefined) {
    const r = firstDeny(
      (roots.length === 0 ? ["."] : roots).map((p) => checkRecursiveRoot(p, walk.cwd, ctx)),
    );
    if (r.decision === "deny") return r;
  }

  if (NET_PROGS.has(prog)) {
    const flag = cmd.argv.slice(1).find((a) => NET_REDIRECT_FLAGS.test(a));
    if (flag !== undefined)
      return deny("network", `${flag} can send the request elsewhere; it is not allowed`);
    const net = firstDeny(
      cmd.argv
        .slice(1)
        .filter((x) => !x.startsWith("-") && !x.startsWith("@"))
        .map((x) => checkUrl(x, walk.cwd, ctx)),
    );
    if (net.decision === "deny") return net;
  }
  if (PKG_PROGS.has(prog)) {
    const urls = cmd.argv
      .slice(1)
      .filter((x) => /^(https?|git\+[a-z]+|ssh):\/\//i.test(x) || x.startsWith("git@"));
    const net = firstDeny(urls.map((x) => checkUrl(x.replace(/^git\+/, ""), walk.cwd, ctx)));
    if (net.decision === "deny") return net;
  }
  return ALLOW;
};

/** Every simple command of a shell line, checked in order (`cd` and branch switches are followed). */
export const checkShell = (command: string, ctx: GuardContext): GuardDecision => {
  if (command.trim() === "") return deny("unparsed-command", "HQ could not read this command");
  let commands: SimpleCommand[];
  try {
    commands = parseShell(command);
  } catch (error) {
    const why = error instanceof ShellParseError ? error.message : "it could not be read";
    return deny(
      "unparsed-command",
      `HQ checks every command before it runs and could not check this one (${why}); write it more simply`,
    );
  }
  const walk: Walk = { cwd: ctx.cwd, git: ctx.git };
  for (const cmd of commands) {
    const prog = programOf(cmd, ctx);
    if (prog === "cd" || prog === "pushd" || prog === "popd") {
      const target = prog === "popd" ? undefined : (nonFlags(cmd.argv.slice(1))[0] ?? "~");
      const next = target === undefined ? undefined : absolutePath(target, walk.cwd, ctx.paths);
      if (next === undefined) {
        return deny(
          "unparsed-command",
          `HQ cannot tell which folder "${target ?? "popd"}" goes to; use a plain path`,
        );
      }
      walk.cwd = next;
      continue;
    }
    const d = checkCommand(cmd, ctx, walk);
    if (d.decision === "deny") return d;
    if (switchesBranch(cmd)) walk.git = { defaultBranch: walk.git.defaultBranch };
  }
  return ALLOW;
};
