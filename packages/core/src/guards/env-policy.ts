import { isInsideWorkspace, type GuardContext } from "./checks.js";
import { absolutePath, isWithin } from "./paths.js";

/** Which environment variables an agent may set, and to what (ADR 0009). */

/** Environment variables that change what a command (git above all) really does. */
export const DANGEROUS_ENV =
  /^(GIT_[A-Z_]*|LD_[A-Z_]+|DYLD_[A-Z_]+|BASH_ENV|ENV|PATH|NODE_OPTIONS|PERL5OPT|PERL5LIB|PYTHONSTARTUP|PYTHONPATH|RUBYOPT|SHELLOPTS|PROMPT_COMMAND|IFS|SSH_ASKPASS|CURL_HOME|WGETRC|HOME|CDPATH|EDITOR|VISUAL|PAGER|[A-Za-z]*_proxy|[A-Z]*_PROXY|npm_config_[A-Za-z_]+|NPM_CONFIG_[A-Z_]+|PIP_[A-Z_]+|UV_INDEX[A-Z_]*|YARN_[A-Z_]*REGISTRY[A-Z_]*)$/;
/** Values of those variables that do nothing harmful (continuing a rebase, quiet prompts…). */
const SAFE_ENV: Readonly<Record<string, RegExp>> = {
  EDITOR: /^(true|:)$/,
  VISUAL: /^(true|:)$/,
  GIT_EDITOR: /^(true|:)$/,
  GIT_SEQUENCE_EDITOR: /^(true|:)$/,
  GIT_TERMINAL_PROMPT: /^[01]$/,
  GIT_PAGER: /^(cat)?$/,
  PAGER: /^(cat)?$/,
  GIT_AUTHOR_NAME: /^[^$`]*$/,
  GIT_AUTHOR_EMAIL: /^[^$`]*$/,
  GIT_COMMITTER_NAME: /^[^$`]*$/,
  GIT_COMMITTER_EMAIL: /^[^$`]*$/,
  NODE_OPTIONS: /^(?!.*(--require|-r\b|--import|--loader|--experimental-loader|--inspect))[^$`]*$/,
};
/** Tool folders under home a `PATH` change or a sourced setup script may use (nvm, cargo, bun…). */
export const HOME_TOOL_DIRS = [
  ".nvm",
  ".cargo",
  ".bun",
  ".deno",
  ".local/bin",
  "go/bin",
  ".pyenv",
  ".rbenv",
  ".sdkman",
  ".volta",
  ".asdf",
  ".fnm",
];

export const inToolDir = (abs: string, ctx: GuardContext): boolean =>
  HOME_TOOL_DIRS.some((d) =>
    isWithin(abs, "/", `${ctx.paths.home}/${d}`, ctx.paths.caseInsensitive, ctx.paths),
  );

/** A `PATH` value that only adds the workspace, tool folders or the existing `$PATH`. */
export const safePathValue = (value: string, cwd: string, ctx: GuardContext): boolean =>
  value.split(/[:;]/).every((part) => {
    if (part === "" || part === "$PATH" || part === "${PATH}") return true;
    const abs = absolutePath(part, cwd, ctx.paths);
    return abs !== undefined && (isInsideWorkspace(abs, "/", ctx) || inToolDir(abs, ctx));
  });

export const envProblem = (
  assignment: string,
  cwd: string,
  ctx: GuardContext,
): string | undefined => {
  const eq = assignment.indexOf("=");
  const name = eq < 0 ? assignment : assignment.slice(0, eq);
  const value = eq < 0 ? "" : assignment.slice(eq + 1);
  if (!DANGEROUS_ENV.test(name)) return undefined;
  if (SAFE_ENV[name]?.test(value) === true) return undefined;
  if (name === "PATH" && eq > 0 && safePathValue(value, cwd, ctx)) return undefined;
  return name;
};
