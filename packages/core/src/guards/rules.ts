import picomatch from "picomatch";
import type { RoleId } from "@kdsah-hq/shared";
import { checkGit } from "./git.js";
import { absolutePath, isWithin, relativeTo } from "./paths.js";
import { baseName, parseShell, ShellParseError, type SimpleCommand } from "./shell.js";
import type { ToolCall } from "./tool-call.js";

/** What the guard knows about the calling agent and its workspace (§1.8 `PreToolUse`). */
export interface GuardContext {
  role: RoleId;
  sandbox: "sbx" | "lite";
  /** The agent's clone; writes must stay inside it. */
  workspace: string;
  /** The working directory of the call (relative paths resolve from here). */
  cwd: string;
  /** Windows and default macOS file systems compare paths case-insensitively. */
  caseInsensitive: boolean;
  /** HQ's own folder (tokens, databases): never readable by an agent. */
  hqHome: string;
  /** Scratch folders a shell command may write to (the OS temp folder). */
  tempDirs: readonly string[];
  /** The daemon's port: agents talk to HQ through MCP and hooks only, never its HTTP API. */
  daemonPort: number;
  defaultBranch: string;
  /** The agent's current task, if any. */
  task?: { id: string; files: readonly string[]; shared: readonly string[] };
  /** Lock patterns held by other tasks (§1.12). */
  lockedByOthers: readonly string[];
  /** Domains the agent may reach (§1.7 effective allowlist; a domain also covers its subdomains). */
  allowedDomains: readonly string[];
}

export type GuardRule =
  | "lead-no-write"
  | "no-task-no-write"
  | "file-scope"
  | "locked-by-other"
  | "outside-workspace"
  | "protected-config"
  | "secret-file"
  | "hq-home"
  | "hq-api"
  | "default-branch-push"
  | "force-push"
  | "ref-deletion"
  | "hook-bypass"
  | "unknown-push-target"
  | "network"
  | "lite-denylist"
  | "unparsed-command";

export type GuardDecision =
  { decision: "allow" } | { decision: "deny"; rule: GuardRule; reason: string };

const deny = (rule: GuardRule, reason: string): GuardDecision => ({
  decision: "deny",
  rule,
  reason,
});
const ALLOW: GuardDecision = { decision: "allow" };

/** Files HQ generates in the workspace (hooks, MCP entry, role file, git hooks): never agent-editable. */
const PROTECTED = [".git", ".claude", ".codex", ".agents", ".mcp.json", ".kdsah-hq-role.md"];

const SECRET_NAMES = [
  /^\.env(\..+)?$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /^\.(npmrc|pypirc|netrc|git-credentials|htpasswd)$/,
];
const SECRET_EXAMPLES = /^\.env\.(example|sample|template|dist)$/;
const SECRET_DIRS =
  /(^|\/)\.(ssh|aws|gnupg|azure|kube|docker)(\/|$)|(^|\/)\.config\/(gh|gcloud|glab-cli)(\/|$)/;

/** Programs that leave the Lite sandbox's reach or tamper with the machine (§1.6, §1.8). */
const LITE_DENY = new Set([
  "sudo",
  "su",
  "doas",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "nc",
  "ncat",
  "netcat",
  "telnet",
  "socat",
  "ftp",
  "mount",
  "umount",
  "chown",
  "crontab",
  "launchctl",
  "systemctl",
  "reg",
  "schtasks",
  "powershell",
  "pwsh",
  "cmd",
  "osascript",
]);
const NET_PROGS = new Set(["curl", "wget", "http", "https", "xh", "aria2c", "httpie"]);
const WRITE_PROGS = new Set([
  "rm",
  "rmdir",
  "mv",
  "tee",
  "touch",
  "truncate",
  "ln",
  "unlink",
  "shred",
]);
const DEVICES = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"]);

const isSecretPath = (abs: string): boolean => {
  const name = baseName(abs);
  if (SECRET_EXAMPLES.test(name)) return false;
  return SECRET_NAMES.some((re) => re.test(name)) || SECRET_DIRS.test(abs);
};

/** Checks one path the call reads (or names): secrets and HQ's own folder are off limits. */
const checkRead = (raw: string, ctx: GuardContext): GuardDecision => {
  const value = raw.startsWith("@") ? raw.slice(1) : raw;
  if (value === "" || value.startsWith("-")) return ALLOW;
  const abs = absolutePath(value, ctx.cwd);
  if (value === "~" || value.startsWith("~/")) {
    if (isSecretPath(value))
      return deny("secret-file", `${value} holds credentials; agents never read it`);
    return ALLOW;
  }
  if (abs === undefined) return ALLOW;
  if (
    isWithin(abs, "/", ctx.hqHome, ctx.caseInsensitive) &&
    !isWithin(abs, "/", ctx.workspace, ctx.caseInsensitive)
  ) {
    return deny("hq-home", "HQ's own folder holds tokens and databases; agents never read it");
  }
  if (isSecretPath(abs)) {
    return deny("secret-file", `${value} holds secrets; ask for what you need with request_access`);
  }
  return ALLOW;
};

/** A secret file, written or read, is refused before any other rule explains something else. */
const checkSecret = (raw: string, ctx: GuardContext): GuardDecision => {
  const abs = absolutePath(raw, ctx.cwd);
  return abs !== undefined && isSecretPath(abs)
    ? deny("secret-file", `${raw} holds secrets; ask for what you need with request_access`)
    : ALLOW;
};

/** Checks one path the call writes. */
const checkWrite = (raw: string, ctx: GuardContext, fromShell: boolean): GuardDecision => {
  if (DEVICES.has(raw) || /^&\d$/.test(raw)) return ALLOW;
  const where = relativeTo(raw, ctx.cwd, ctx.workspace, ctx.caseInsensitive);
  if (!where.inside) {
    if (fromShell && ctx.tempDirs.some((d) => isWithin(raw, ctx.cwd, d, ctx.caseInsensitive))) {
      return ALLOW;
    }
    return deny(
      "outside-workspace",
      `${raw} is outside your workspace; change files only in your clone`,
    );
  }
  const rel = where.rel;
  const top = rel.split("/")[0] ?? "";
  if (rel === "" || PROTECTED.includes(top)) {
    return deny(
      "protected-config",
      `${rel === "" ? "The workspace root" : rel} is managed by HQ and cannot be changed`,
    );
  }
  if (ctx.role === "lead") {
    return deny(
      "lead-no-write",
      "The lead plans and reviews; code is written by the team (create a task instead)",
    );
  }
  if (ctx.task === undefined) {
    return deny(
      "no-task-no-write",
      "You have no task, so you may not change files; call get_my_task",
    );
  }
  const match = (patterns: readonly string[]) =>
    patterns.length > 0 &&
    picomatch(patterns as string[], { dot: true, nocase: ctx.caseInsensitive })(rel);
  if (match(ctx.lockedByOthers)) {
    return deny("locked-by-other", `${rel} is locked by another task; wait, or ask the lead`);
  }
  if (!match([...ctx.task.files, ...ctx.task.shared])) {
    return deny(
      "file-scope",
      `${rel} is not in task ${ctx.task.id}'s files (${ctx.task.files.join(", ")}); ask the lead to widen the task`,
    );
  }
  return ALLOW;
};

const hostAllowed = (host: string, ctx: GuardContext): boolean => {
  const h = host.toLowerCase().replace(/\.$/, "");
  return ctx.allowedDomains.some((d) => h === d || h.endsWith(`.${d}`));
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/** Checks a URL (or `host[:port]/path`) the call would reach. */
const checkUrl = (raw: string, ctx: GuardContext): GuardDecision => {
  if (raw.includes("$")) return deny("network", `HQ cannot tell which site "${raw}" reaches`);
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    return ALLOW; // not a URL (a flag value, a file name)
  }
  const host = url.hostname.toLowerCase();
  if (LOCAL_HOSTS.has(host)) {
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    return port === ctx.daemonPort
      ? deny("hq-api", "Talk to HQ through your MCP tools, not its HTTP API")
      : ALLOW;
  }
  if (!host.includes(".")) return ALLOW; // a bare word, not a host
  if (hostAllowed(host, ctx)) return ALLOW;
  return deny(
    "network",
    `${host} is not on your allowlist; ask for it with request_access (kind "domain")`,
  );
};

const firstDeny = (decisions: Iterable<GuardDecision>): GuardDecision => {
  for (const d of decisions) if (d.decision === "deny") return d;
  return ALLOW;
};

/** The paths a shell command writes: redirections, and the targets of file-changing programs. */
const shellWrites = (cmd: SimpleCommand): string[] => {
  const out = cmd.redirects
    .filter((r) => r.op.includes(">") && !r.op.endsWith(">&"))
    .map((r) => r.target);
  const prog = cmd.argv[0] === undefined ? "" : baseName(cmd.argv[0]);
  const args = cmd.argv.slice(1).filter((a) => !a.startsWith("-"));
  if (WRITE_PROGS.has(prog)) out.push(...args);
  if (prog === "cp" || prog === "install") out.push(...args.slice(-1));
  if ((prog === "sed" || prog === "perl") && cmd.argv.some((a) => /^-[a-zA-Z]*i/.test(a))) {
    out.push(...args.slice(prog === "sed" ? 1 : 1));
  }
  return out;
};

const checkShell = (command: string, ctx: GuardContext): GuardDecision => {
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
  for (const cmd of commands) {
    const prog = cmd.argv[0] === undefined ? "" : baseName(cmd.argv[0]).replace(/\.exe$/i, "");
    const git = checkGit(cmd, ctx.defaultBranch);
    if (git !== undefined) return deny(git.rule, git.reason);
    if (ctx.sandbox === "lite") {
      const banned = [...cmd.wrappers, prog].find((p) => LITE_DENY.has(p));
      if (banned !== undefined) {
        return deny("lite-denylist", `${banned} is not allowed for agents in Lite mode`);
      }
    }
    // Written paths are judged as writes (outside the workspace, file scope…); everything else the
    // command names is checked as a read (secrets, HQ's folder), before any network check.
    const written = shellWrites(cmd);
    const writes = firstDeny(written.map((p) => checkWrite(p, ctx, true)));
    if (writes.decision === "deny") return writes;
    const named = [
      ...cmd.argv
        .slice(1)
        .flatMap((x) => (x.includes("=") ? [x, x.slice(x.indexOf("=") + 1)] : [x])),
      ...cmd.redirects.map((r) => r.target),
    ].filter((x) => !written.includes(x));
    const reads = firstDeny(named.map((x) => checkRead(x, ctx)));
    if (reads.decision === "deny") return reads;
    if (NET_PROGS.has(prog)) {
      const net = firstDeny(
        cmd.argv
          .slice(1)
          .filter((x) => !x.startsWith("-") && !x.startsWith("@"))
          .map((x) => checkUrl(x, ctx)),
      );
      if (net.decision === "deny") return net;
    }
  }
  return ALLOW;
};

/**
 * Decides a `PreToolUse` call (§1.8): the first rule that refuses wins and its reason goes back to the
 * agent. Everything is decided from the call and `ctx`; nothing here touches the disk or network.
 */
export const evaluatePreToolUse = (ctx: GuardContext, call: ToolCall): GuardDecision => {
  switch (call.kind) {
    case "write":
      if (call.paths.length === 0)
        return deny("unparsed-command", `HQ could not tell which file ${call.tool} changes`);
      return firstDeny(
        call.paths.flatMap((p) => [
          checkSecret(p, ctx),
          checkWrite(p, ctx, false),
          checkRead(p, ctx),
        ]),
      );
    case "read":
      return firstDeny(call.paths.map((p) => checkRead(p, ctx)));
    case "shell":
      return checkShell(call.command, ctx);
    case "web":
      return call.url === undefined ? ALLOW : checkUrl(call.url, ctx);
    case "other":
      return ALLOW;
  }
};
