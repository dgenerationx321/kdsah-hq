import picomatch from "picomatch";
import type { RoleId } from "@kdsah-hq/shared";
import type { GitState } from "./git.js";
import { absolutePath, isUnresolved, isWithin, relativeTo, type PathStyle } from "./paths.js";
import { baseName } from "./shell.js";

/** What the guard knows about the calling agent and its workspace (§1.8 `PreToolUse`, ADR 0009). */
export interface GuardContext {
  role: RoleId;
  sandbox: "sbx" | "lite";
  /** The agent's clone; writes must stay inside it. */
  workspace: string;
  /** The working directory of the call (relative paths resolve from here). */
  cwd: string;
  /** Home folder, Windows spellings, case rules. */
  paths: PathStyle;
  /** HQ's own folder (tokens, databases): never readable by an agent. */
  hqHome: string;
  /** Scratch folders a shell command may write to (the OS temp folders). */
  tempDirs: readonly string[];
  /** The daemon's port: agents talk to HQ through MCP and hooks only, never its HTTP API. */
  daemonPort: number;
  /** Default branch, and the clone's current branch and upstream when the daemon could read them. */
  git: GitState;
  /** The agent's current task, if any. */
  task?: {
    id: string;
    files: readonly string[];
    shared: readonly string[];
    /** The setup test run (OQ-32): the lead's one write, limited to the task's files. */
    origin?: "setup-test-run";
  };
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
  | "git-config"
  | "env-override"
  | "network"
  | "lite-denylist"
  | "unparsed-command"
  | "foreign-mcp";

export type GuardDecision =
  { decision: "allow" } | { decision: "deny"; rule: GuardRule; reason: string };

export const deny = (rule: GuardRule, reason: string): GuardDecision => ({
  decision: "deny",
  rule,
  reason,
});
export const ALLOW: GuardDecision = { decision: "allow" };

export const firstDeny = (decisions: Iterable<GuardDecision>): GuardDecision => {
  for (const d of decisions) if (d.decision === "deny") return d;
  return ALLOW;
};

/**
 * Files HQ generates in the workspace (hooks, MCP entry, role file, git hooks) and the project's own HQ
 * config (`.kdsah-hq/`: network.yaml, project.json — owned by the user, §1.7, §2.6): never agent-editable.
 */
export const PROTECTED = [
  ".git",
  ".claude",
  ".codex",
  ".agents",
  ".mcp.json",
  ".kdsah-hq-role.md",
  ".kdsah-hq",
];

/** Folders tools regenerate and git ignores; clearing them is not a code change. */
const GENERATED = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "coverage",
  ".turbo",
  "out",
  "target",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".cache",
  ".venv",
  "venv",
  ".parcel-cache",
]);

const SECRET_NAMES = [
  /^\.env(\..+)?$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /^\.(npmrc|pypirc|netrc|git-credentials|htpasswd)$/,
  /^credentials(\.json|\.toml)?$/,
  /^\.credentials\.json$/,
  /^auth\.json$/,
  /^\.(pgpass|vault-token|yarnrc\.yml|my\.cnf|s3cfg|boto|dockercfg)$/,
  /_history$/,
  /^\.?(bash|zsh|fish|python|node_repl|psql|mysql)_?history$/,
  /^(hub|hosts\.yml)$/,
  /^settings-security\.xml$/,
];
const SECRET_EXAMPLES = /^\.env\.(example|sample|template|dist)$/;
const SECRET_DIRS =
  /(^|\/)\.(ssh|aws|gnupg|azure|kube|docker|claude|codex|cargo|terraform\.d|m2|password-store|local\/share\/keyrings)(\/|$)|(^|\/)\.config\/(gh|gcloud|glab-cli|hub|op|doctl|heroku)(\/|$)|(^|\/)Library\/(Keychains|Application Support\/Code\/User\/globalStorage)(\/|$)/;
/** Names a glob could match that would be secrets (`cat ~/.e*`). */
const SECRET_SAMPLES = [
  ".env",
  ".env.local",
  "id_rsa",
  "id_ed25519",
  "server.key",
  "cert.pem",
  ".npmrc",
  ".netrc",
  "credentials",
];

const fold = (s: string, ctx: GuardContext) => (ctx.paths.caseInsensitive ? s.toLowerCase() : s);

/**
 * A repository path (relative, `/`-separated) that names a secret by the guards' own lists: Autopilot
 * leaves PRs touching one to the user (ADR 0086). Case-insensitive, like Windows and macOS.
 */
export const isSecretRepoPath = (rel: string): boolean => {
  const lower = rel.toLowerCase();
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  if (SECRET_EXAMPLES.test(name)) return false;
  return SECRET_NAMES.some((re) => re.test(name)) || SECRET_DIRS.test(lower);
};

const isSecretPath = (abs: string, ctx: GuardContext): boolean => {
  const name = fold(baseName(abs), ctx);
  if (SECRET_EXAMPLES.test(name)) return false;
  return SECRET_NAMES.some((re) => re.test(name)) || SECRET_DIRS.test(fold(abs, ctx));
};

const within = (abs: string, dir: string, ctx: GuardContext): boolean =>
  isWithin(abs, "/", dir, ctx.paths.caseInsensitive, ctx.paths);

const inWorkspace = (abs: string, ctx: GuardContext): boolean => within(abs, ctx.workspace, ctx);

/** True if `raw` (from `cwd`) resolves to a path inside the agent's workspace. */
export const isInsideWorkspace = (raw: string, cwd: string, ctx: GuardContext): boolean => {
  const abs = unresolvable(raw) ? undefined : absolutePath(raw, cwd, ctx.paths);
  return abs !== undefined && inWorkspace(abs, ctx);
};

/** HQ's folder is off limits, except the agent's own workspace inside it. */
const inHqHome = (abs: string, ctx: GuardContext): boolean =>
  within(abs, ctx.hqHome, ctx) && !inWorkspace(abs, ctx);

const unresolvable = (value: string): boolean =>
  isUnresolved(value.replace(/^(\$HOME|\$\{HOME\})(?=\/|$)/, "~"));

/**
 * Checks one path the call reads or names. Secrets outside the workspace and HQ's own folder are off
 * limits; inside the workspace (a fresh clone holds only committed files) reading is free.
 * `strict`: the path comes from a program that reads files, so a path HQ cannot resolve is refused.
 */
export const checkRead = (
  raw: string,
  cwd: string,
  ctx: GuardContext,
  strict = false,
  /** The word was quoted: `$` and `~` in it are plain text, not variables. */
  literal = false,
): GuardDecision => {
  const value = raw.startsWith("@") ? raw.slice(1) : raw;
  if (value === "" || value.startsWith("-")) return ALLOW;
  const dynamicPath = !literal && unresolvable(value);
  const abs = dynamicPath ? undefined : absolutePath(value, cwd, ctx.paths, literal);
  if (abs === undefined) {
    // A `$VAR` path is refused only where a program reads it; a literal path HQ will not
    // interpret (UNC share, \\?\Volume{…}, 8.3 short name, /proc link) is always refused.
    return strict || !dynamicPath
      ? deny("secret-file", `HQ cannot tell which file "${value}" is; name it directly`)
      : ALLOW;
  }
  if (inHqHome(abs, ctx)) {
    return deny("hq-home", "HQ's own folder holds tokens and databases; agents never read it");
  }
  if (!inWorkspace(abs, ctx) && isSecretPath(abs, ctx)) {
    return deny(
      "secret-file",
      `${value} holds credentials; ask for what you need with request_access`,
    );
  }
  return ALLOW;
};

/** A folder searched recursively must not contain HQ's folder or the home folder's secrets. */
export const checkRecursiveRoot = (raw: string, cwd: string, ctx: GuardContext): GuardDecision => {
  const abs = unresolvable(raw) ? undefined : absolutePath(raw === "" ? "." : raw, cwd, ctx.paths);
  if (abs === undefined) return deny("secret-file", `HQ cannot tell which folder "${raw}" is`);
  if (inWorkspace(abs, ctx)) return ALLOW;
  if (within(ctx.hqHome, abs, ctx) || inHqHome(abs, ctx)) {
    return deny("hq-home", "Searching this folder would read HQ's own files (tokens, databases)");
  }
  if (within(ctx.paths.home, abs, ctx) || SECRET_DIRS.test(fold(abs, ctx))) {
    return deny(
      "secret-file",
      "Searching your home folder would read credentials; search the workspace",
    );
  }
  return ALLOW;
};

/** An unquoted glob outside the workspace that could match a secret or HQ's folder is refused. */
export const checkGlob = (raw: string, cwd: string, ctx: GuardContext): GuardDecision => {
  const firstGlob = raw.search(/[*?[{]/);
  const slash = firstGlob < 0 ? -1 : raw.lastIndexOf("/", firstGlob);
  const dir = slash < 0 ? "." : raw.slice(0, slash + 1);
  const abs = unresolvable(dir) ? undefined : absolutePath(dir, cwd, ctx.paths);
  if (abs === undefined) return deny("secret-file", `HQ cannot tell which files "${raw}" names`);
  if (inWorkspace(abs, ctx)) return ALLOW;
  const pattern = raw.slice(slash + 1);
  const matches = picomatch(pattern, { dot: true, nocase: true });
  if (inHqHome(abs, ctx)) {
    return deny("hq-home", "That pattern could read HQ's own files (tokens, databases)");
  }
  if (within(ctx.hqHome, abs, ctx)) {
    // The folder holds HQ's folder: refused only if the pattern could reach into it.
    const hq = relativeTo(ctx.hqHome, "/", abs, ctx.paths.caseInsensitive, ctx.paths);
    const firstSegment = hq.inside ? (hq.rel.split("/")[0] ?? "") : "";
    const firstPart = pattern.split("/")[0] ?? "";
    if (pattern.includes("**") || picomatch(firstPart, { dot: true, nocase: true })(firstSegment)) {
      return deny("hq-home", "That pattern could read HQ's own files (tokens, databases)");
    }
  }
  if (SECRET_SAMPLES.some((s) => matches(s)) || SECRET_DIRS.test(fold(abs, ctx))) {
    return deny("secret-file", `"${raw}" could match a credentials file; name the file you need`);
  }
  return ALLOW;
};

/** Checks one path the call writes (`fromShell`: scratch writes to the temp folder are fine). */
export const checkWrite = (
  raw: string,
  cwd: string,
  ctx: GuardContext,
  fromShell: boolean,
): GuardDecision => {
  if (["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"].includes(raw) || /^&?\d$/.test(raw)) {
    return ALLOW;
  }
  if (unresolvable(raw)) {
    return deny("outside-workspace", `HQ cannot tell where "${raw}" is; name the file directly`);
  }
  const where = relativeTo(raw, cwd, ctx.workspace, ctx.paths.caseInsensitive, ctx.paths);
  if (!where.inside) {
    const temp = ctx.tempDirs.some((d) =>
      isWithin(raw, cwd, d, ctx.paths.caseInsensitive, ctx.paths),
    );
    if (fromShell && temp) return ALLOW;
    const abs = absolutePath(raw, cwd, ctx.paths);
    if (abs !== undefined && inHqHome(abs, ctx)) {
      return deny("hq-home", "HQ's own folder is not yours to change");
    }
    return deny(
      "outside-workspace",
      `${raw} is outside your workspace; change files only in your clone`,
    );
  }
  const rel = where.rel;
  const segments = rel.split("/").map((s) => fold(s, ctx));
  if (rel === "" || PROTECTED.includes(segments[0] ?? "")) {
    return deny(
      "protected-config",
      `${rel === "" ? "The workspace root" : rel} is managed by HQ and cannot be changed`,
    );
  }
  if (segments.some((s) => GENERATED.has(s))) return ALLOW;
  if (ctx.role === "lead" && ctx.task?.origin !== "setup-test-run") {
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
    picomatch(patterns as string[], { dot: true, nocase: ctx.paths.caseInsensitive })(rel);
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
