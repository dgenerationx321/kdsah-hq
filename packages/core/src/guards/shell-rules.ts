import {
  ALLOW,
  checkGlob,
  checkRead,
  checkRecursiveRoot,
  checkWrite,
  deny,
  firstDeny,
  type GuardContext,
  type GuardDecision,
} from "./checks.js";
import { checkGit, switchesBranch, type GitState } from "./git.js";
import { absolutePath } from "./paths.js";
import { parseShell, ShellParseError, type SimpleCommand } from "./shell.js";
import {
  DECLARERS,
  LITE_DENY,
  namedOf,
  NET_PROGS,
  netArgs,
  nonFlags,
  PKG_PROGS,
  programOf,
  READ_PROGS,
  recursiveRoots,
  writesOf,
} from "./shell-effects.js";
import { envProblem } from "./env-policy.js";
import { checkHiddenCode } from "./hidden-code.js";
import { patchPaths } from "./tool-call.js";
import { checkUrl } from "./url-check.js";

interface Walk {
  /** Every folder the line may be in (a `cd` can fail or run in a subshell, so all are kept). */
  cwds: string[];
  git: GitState;
  /** Variables set earlier on the line, expanded where they are used. */
  vars: Map<string, string>;
}

const VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

const expandVars = (word: string, vars: ReadonlyMap<string, string>): string =>
  word.replace(VAR, (m: string, a?: string, b?: string) => {
    const name = a ?? b ?? "";
    return name === "HOME" ? m : (vars.get(name) ?? m);
  });

/** Runs a check for every folder the line may be in; the first refusal wins. */
const everyCwd = (walk: Walk, check: (cwd: string) => GuardDecision): GuardDecision =>
  firstDeny(walk.cwds.map(check));

const checkEnv = (
  cmd: SimpleCommand,
  prog: string,
  ctx: GuardContext,
  walk: Walk,
): GuardDecision => {
  const cwd0 = walk.cwds.at(-1) ?? ctx.cwd;
  for (const a of cmd.assignments) {
    const bad = envProblem(a, cwd0, ctx);
    if (bad !== undefined) {
      return deny(
        "env-override",
        `Setting ${bad} changes what commands really do; it is not allowed`,
      );
    }
    const value = a.slice(a.indexOf("=") + 1);
    const read = everyCwd(walk, (cwd) => checkRead(value, cwd, ctx));
    if (read.decision === "deny") return read;
  }
  if (!DECLARERS.has(prog)) return ALLOW;
  if (prog === "alias") {
    return deny("env-override", "Aliases change what later commands do; they are not allowed");
  }
  for (const a of cmd.argv.slice(1).filter((x) => !x.startsWith("-"))) {
    const bad = envProblem(a, cwd0, ctx);
    if (bad !== undefined) {
      return deny(
        "env-override",
        `${prog} ${bad} changes what later commands do; it is not allowed`,
      );
    }
    if (a.includes("=")) walk.vars.set(a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1));
  }
  return ALLOW;
};

const checkNetwork = (
  cmd: SimpleCommand,
  prog: string,
  ctx: GuardContext,
  cwd: string,
): GuardDecision => {
  if (NET_PROGS.has(prog)) {
    const net = netArgs(prog, cmd.argv.slice(1));
    if (net.refused !== undefined) {
      return deny("network", `${net.refused} can send the request elsewhere; it is not allowed`);
    }
    if (net.globbing && net.urls.some((u) => /[[{]/.test(u))) {
      return deny("network", "URL patterns ([…], {…}) are not allowed; name the URL, or add -g");
    }
    const n = firstDeny(net.urls.map((u) => checkUrl(u, cwd, ctx, true)));
    if (n.decision === "deny") return n;
  }
  if (PKG_PROGS.has(prog)) {
    const args = cmd.argv.slice(1);
    const registries = args.flatMap((a, i) => {
      const m = /^--(registry|index-url|extra-index-url|index|default-index)(=(.*))?$/.exec(a);
      if (m === null) return a === "-i" && prog.startsWith("pip") ? [args[i + 1] ?? ""] : [];
      return [m[3] ?? args[i + 1] ?? ""];
    });
    const urls = args.filter(
      (x) => /^(https?|git\+[a-z]+|ssh):\/\//i.test(x) || x.startsWith("git@"),
    );
    return firstDeny(
      [...registries, ...urls].map((x) => checkUrl(x.replace(/^git\+/, ""), cwd, ctx, true)),
    );
  }
  return ALLOW;
};

const checkCommand = (raw: SimpleCommand, ctx: GuardContext, walk: Walk): GuardDecision => {
  // Expand variables set earlier on this line (only where the shell would expand them).
  const dyn = new Set(raw.dynamic);
  const cmd: SimpleCommand = {
    ...raw,
    argv: raw.argv.map((w) => (dyn.has(w) ? expandVars(w, walk.vars) : w)),
    redirects: raw.redirects.map((r) => ({ ...r, target: expandVars(r.target, walk.vars) })),
    dynamic: raw.dynamic.map((w) => expandVars(w, walk.vars)),
  };
  const prog = programOf(cmd, ctx);
  const cwd0 = walk.cwds.at(-1) ?? ctx.cwd;

  for (const step of [
    () => checkEnv(cmd, prog, ctx, walk),
    () => checkHiddenCode(cmd, prog, ctx, walk.cwds),
  ]) {
    const d = step();
    if (d.decision === "deny") return d;
  }
  const git = checkGit(cmd, walk.git);
  if (git !== undefined) return deny(git.rule, git.reason);
  if (ctx.sandbox === "lite") {
    const banned = [...cmd.wrappers, prog].find((p) => LITE_DENY.has(p));
    if (banned !== undefined) {
      return deny("lite-denylist", `${banned} is not allowed for agents in Lite mode`);
    }
  }
  if (prog === "apply_patch" || prog === "applypatch") {
    const paths = patchPaths(cmd.argv[1] ?? cmd.stdin[0] ?? "");
    if (paths.length === 0) {
      return deny("unparsed-command", "HQ could not tell which files this patch changes");
    }
    const d = everyCwd(walk, (cwd) => firstDeny(paths.map((p) => checkWrite(p, cwd, ctx, false))));
    if (d.decision === "deny") return d;
  }

  const written = writesOf(cmd, prog);
  const writes = everyCwd(walk, (cwd) =>
    firstDeny(written.map((p) => checkWrite(p, cwd, ctx, true))),
  );
  if (writes.decision === "deny") return writes;

  const strict = READ_PROGS.has(prog);
  const dynamic = new Set(cmd.dynamic);
  const named = namedOf(cmd).filter((x) => !written.includes(x) && !cmd.globs.includes(x));
  const netReads = NET_PROGS.has(prog) ? netArgs(prog, cmd.argv.slice(1)).reads : [];
  const reads = everyCwd(walk, (cwd) =>
    firstDeny([
      ...named.map((x) => checkRead(x, cwd, ctx, strict && dynamic.has(x), !dynamic.has(x))),
      ...netReads.map((x) => checkRead(x, cwd, ctx, true)),
    ]),
  );
  if (reads.decision === "deny") return reads;
  const globs = everyCwd(walk, (cwd) => firstDeny(cmd.globs.map((g) => checkGlob(g, cwd, ctx))));
  if (globs.decision === "deny") return globs;
  const roots = recursiveRoots(cmd, prog);
  if (roots !== undefined) {
    const r = everyCwd(walk, (cwd) =>
      firstDeny((roots.length === 0 ? ["."] : roots).map((p) => checkRecursiveRoot(p, cwd, ctx))),
    );
    if (r.decision === "deny") return r;
  }
  return checkNetwork(cmd, prog, ctx, cwd0);
};

const followCd = (
  cmd: SimpleCommand,
  prog: string,
  ctx: GuardContext,
  walk: Walk,
): GuardDecision => {
  const args = cmd.argv.slice(1);
  const target = prog === "popd" ? undefined : (nonFlags(args)[0] ?? "~");
  if (
    target === undefined ||
    args.some((a) => a === "-" || /^[+-]\d+$/.test(a)) ||
    target === "-" ||
    /^[+-]\d+$/.test(target) ||
    (cmd.dynamic.includes(target) && /\$|^~[^/]/.test(target))
  ) {
    return deny(
      "unparsed-command",
      `HQ cannot tell which folder "${target ?? prog}" goes to; use a plain path`,
    );
  }
  const next = walk.cwds.map((c) => absolutePath(target, c, ctx.paths));
  const resolved = next.filter((n): n is string => n !== undefined);
  if (resolved.length !== next.length) {
    return deny(
      "unparsed-command",
      `HQ cannot tell which folder "${target}" goes to; use a plain path`,
    );
  }
  walk.cwds = [...new Set([...walk.cwds, ...resolved])];
  return ALLOW;
};

/** Every simple command of a shell line, checked in order (`cd` and branch switches are followed). */
export const checkShell = (
  command: string,
  ctx: GuardContext,
  cwd: string = ctx.cwd,
): GuardDecision => {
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
  const walk: Walk = { cwds: [cwd], git: ctx.git, vars: new Map() };
  for (const cmd of commands) {
    const prog = programOf(cmd, ctx);
    if (prog === "cd" || prog === "pushd" || prog === "popd") {
      const env = checkEnv(cmd, prog, ctx, walk);
      if (env.decision === "deny") return env;
      const d = followCd(cmd, prog, ctx, walk);
      if (d.decision === "deny") return d;
      continue;
    }
    if (cmd.argv.length === 0) {
      // `NAME=value` on its own sets a shell variable for the rest of the line.
      for (const a of cmd.assignments) {
        const bad = envProblem(a, walk.cwds.at(-1) ?? cwd, ctx);
        if (bad !== undefined) {
          return deny(
            "env-override",
            `Setting ${bad} changes what commands really do; it is not allowed`,
          );
        }
        walk.vars.set(
          a.slice(0, a.indexOf("=")),
          expandVars(a.slice(a.indexOf("=") + 1), walk.vars),
        );
      }
    }
    const d = checkCommand(cmd, ctx, walk);
    if (d.decision === "deny") return d;
    if (switchesBranch(cmd)) walk.git = { defaultBranch: walk.git.defaultBranch };
  }
  return ALLOW;
};
