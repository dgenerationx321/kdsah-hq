/**
 * A small, conservative POSIX-shell reader for the `PreToolUse` guard (§1.8, ADR 0009). It finds every
 * simple command a shell line would run — including inside `$(…)`, backticks, `<(…)`, heredocs,
 * `sh -c "…"`, `env -S "…"` and `find -exec …` — with its arguments, assignments, redirections and
 * heredoc bodies. It does not expand anything: words with unquoted glob or brace characters are
 * reported so callers can treat them as unknown, and `$` stays in values for the same reason.
 * Anything it cannot read with certainty throws `ShellParseError`; the guard then refuses the call.
 */

export { ShellParseError } from "./shell-error.js";
import { ShellParseError } from "./shell-error.js";
import { tokenize, type Word } from "./shell-tokens.js";

export interface Redirect {
  op: string;
  target: string;
}

export interface SimpleCommand {
  /** Arguments after wrappers (`env`, `sudo`, `nohup`…) and `A=b` assignments are removed. */
  argv: string[];
  /** Wrapper programs that were removed, e.g. `["sudo"]`. */
  wrappers: string[];
  /** `NAME=value` assignments in front of the command or given to `env`. */
  assignments: string[];
  redirects: Redirect[];
  /** Arguments that contain unquoted `*`, `?`, `[` or `{` (the shell would expand them). */
  globs: string[];
  /** Heredoc and here-string bodies given to the command (its standard input). */
  stdin: string[];
  /** The command reads a script from standard input (`… | sh`, `bash -s`, `bash < file`). */
  readsScriptFromStdin: boolean;
}

const MAX_DEPTH = 8;
const MAX_LENGTH = 100_000;

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const WRAPPERS = new Set([
  "sudo",
  "doas",
  "time",
  "nohup",
  "command",
  "builtin",
  "exec",
  "nice",
  "env",
  "xargs",
  "stdbuf",
  "timeout",
  "setsid",
  "watch",
  "ionice",
  "chronic",
  "unbuffer",
]);
const LEADING_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{"]);
const CLOSING_KEYWORDS = new Set(["fi", "done", "}"]);
const REFUSED_FIRST = new Set(["case", "function", "eval", "coproc", "trap"]);

export const baseName = (p: string): string => p.replace(/\\/g, "/").split("/").at(-1) ?? p;

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

interface Unwrapped {
  argv: string[];
  wrappers: string[];
  assignments: string[];
  splitString?: string;
}

/** Removes assignments and wrapper programs (`sudo -u x`, `env -i`, `nice -n 5`, …). */
const unwrap = (argv: string[]): Unwrapped => {
  const wrappers: string[] = [];
  const assignments: string[] = [];
  let rest = [...argv];
  let splitString: string | undefined;
  for (;;) {
    while (rest.length > 0 && ASSIGNMENT.test(rest[0] ?? "")) {
      assignments.push(rest[0] ?? "");
      rest = rest.slice(1);
    }
    const head = rest[0];
    if (head === undefined || !WRAPPERS.has(baseName(head))) break;
    const wrapper = baseName(head);
    wrappers.push(wrapper);
    rest = rest.slice(1);
    while (rest.length > 0 && (rest[0] ?? "").startsWith("-")) {
      const opt = rest[0] ?? "";
      rest = rest.slice(1);
      if (wrapper === "env" && (opt === "-S" || opt === "--split-string")) {
        splitString = rest[0];
        rest = rest.slice(1);
        continue;
      }
      if (wrapper === "env" && opt.startsWith("-S") && opt.length > 2) {
        splitString = opt.slice(2);
        continue;
      }
      if (/^-(u|g|n|s|k|I|L|P|E|d|c|C)$/.test(opt) && rest.length > 0) rest = rest.slice(1);
      if (opt === "--") break;
    }
    if (wrapper === "timeout" && rest.length > 0) rest = rest.slice(1); // the duration
  }
  return splitString === undefined
    ? { argv: rest, wrappers, assignments }
    : { argv: rest, wrappers, assignments, splitString };
};

const quoteAll = (argv: string[]): string =>
  argv.map((x) => `'${x.replace(/'/g, "'\\''")}'`).join(" ");

/** Every simple command `input` would run, in order. Throws `ShellParseError` when unsure. */
export const parseShell = (input: string, depth = 0): SimpleCommand[] => {
  if (depth > MAX_DEPTH) throw new ShellParseError("commands nested too deeply");
  if (input.length > MAX_LENGTH) throw new ShellParseError("command is too long to check");
  const subs: string[] = [];
  const tokens = tokenize(input, subs);
  const commands: SimpleCommand[] = [];
  let words: Word[] = [];
  let redirects: Redirect[] = [];
  let stdin: string[] = [];
  let pipedIn = false;

  const end = (nextIsPipe: boolean) => {
    let list = words;
    while (list.length > 0 && LEADING_KEYWORDS.has(list[0]?.v ?? "")) list = list.slice(1);
    if (list.length === 1 && CLOSING_KEYWORDS.has(list[0]?.v ?? "")) list = [];
    const first = list[0]?.v;
    if (first !== undefined && REFUSED_FIRST.has(first)) {
      throw new ShellParseError(`cannot check a shell "${first}" construct`);
    }
    if (first === "for" || first === "select") {
      // The loop's word list is checked like an argument list (it may name files).
      const inAt = list.findIndex((w) => w.v === "in");
      const items = inAt < 0 ? [] : list.slice(inAt + 1);
      commands.push({
        argv: ["(for)", ...items.map((w) => w.v)],
        wrappers: [],
        assignments: [],
        redirects: [],
        globs: items.filter((w) => w.glob).map((w) => w.v),
        stdin: [],
        readsScriptFromStdin: false,
      });
      list = [];
    }
    if (list.length > 0 || redirects.length > 0) {
      const unwrapped = unwrap(list.map((w) => w.v));
      const prog = unwrapped.argv[0] === undefined ? "" : baseName(unwrapped.argv[0]);
      const shellReadsStdin =
        SHELLS.has(prog) &&
        (unwrapped.argv.includes("-s") ||
          (unwrapped.argv.length === 1 && (pipedIn || redirects.some((r) => r.op.endsWith("<")))));
      if (SHELLS.has(prog) && !shellReadsStdin) {
        const c = unwrapped.argv.findIndex((x, n) => n > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(x));
        if (c > 0) {
          const script = unwrapped.argv[c + 1];
          if (script === undefined) throw new ShellParseError(`${prog} -c without a script`);
          commands.push(...parseShell(script, depth + 1));
        }
      }
      if (unwrapped.splitString !== undefined) {
        commands.push(...parseShell(unwrapped.splitString, depth + 1));
      }
      if (prog === "find") {
        const at = unwrapped.argv.findIndex((x) => /^-(exec|execdir|ok|okdir)$/.test(x));
        if (at > 0) {
          const stop = unwrapped.argv.findIndex((x, n) => n > at && (x === ";" || x === "+"));
          const inner = unwrapped.argv.slice(at + 1, stop < 0 ? undefined : stop);
          commands.push(...parseShell(quoteAll(inner), depth + 1));
        }
      }
      commands.push({
        argv: unwrapped.argv,
        wrappers: unwrapped.wrappers,
        assignments: unwrapped.assignments,
        redirects,
        globs: list.filter((w) => w.glob).map((w) => w.v),
        stdin,
        readsScriptFromStdin: shellReadsStdin,
      });
    }
    words = [];
    redirects = [];
    stdin = [];
    pipedIn = nextIsPipe;
  };

  for (let k = 0; k < tokens.length; k += 1) {
    const tok = tokens[k];
    if (tok === undefined) continue;
    if (tok.t === "word") words.push(tok);
    else if (tok.t === "op") {
      const next = tokens[k + 1];
      if (tok.v === "(" && words.length > 0 && next?.t === "op" && next.v === ")") {
        throw new ShellParseError("cannot check a shell function definition");
      }
      end(tok.v === "|");
    } else if (tok.t === "heredoc") {
      stdin.push(tok.body ?? "");
    } else {
      const target = tokens[k + 1];
      if (target?.t !== "word") throw new ShellParseError(`redirection ${tok.v} without a target`);
      if (tok.v.endsWith("<<<")) stdin.push(target.v);
      else redirects.push({ op: tok.v, target: target.v });
      k += 1;
    }
  }
  end(false);
  for (const sub of subs) commands.push(...parseShell(sub, depth + 1));
  return commands;
};
