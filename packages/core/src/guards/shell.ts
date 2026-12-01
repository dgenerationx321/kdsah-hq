/**
 * A small, conservative POSIX-shell reader for the `PreToolUse` guard (§1.8). It finds every simple
 * command a shell line would run — including inside `$(…)`, backticks, `<(…)`, unquoted heredocs and
 * `sh -c "…"` — with its arguments and redirections. It does not expand variables; callers treat a
 * `$` in a value they need as unknown. Anything it cannot read with certainty throws
 * `ShellParseError`, and the guard denies the call (never guesses).
 */

export class ShellParseError extends Error {}

export interface Redirect {
  op: string;
  target: string;
}

export interface SimpleCommand {
  /** Arguments after wrappers (`env`, `sudo`, `nohup`…) and `A=b` assignments are removed. */
  argv: string[];
  /** Wrapper programs that were removed, e.g. `["sudo"]`. */
  wrappers: string[];
  redirects: Redirect[];
}

const MAX_DEPTH = 8;
const MAX_LENGTH = 100_000;

type Token =
  | { t: "word"; v: string }
  | { t: "op"; v: string }
  | { t: "redir"; v: string }
  | { t: "heredoc"; quoted: boolean; delim: string };

const REDIRECT = /^(?:\d*(?:>>|>\||>&|>|<<<|<<-|<<|<>|<&|<)|&>>|&>)/;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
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
]);
const LEADING_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{"]);
const CLOSING_KEYWORDS = new Set(["fi", "done", "}"]);

/** Reads a `$(…)` / `<(…)` body starting after its `(`; returns the body and the index after `)`. */
const readParenBody = (s: string, start: number): { body: string; end: number } => {
  let depth = 1;
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "'") {
      const close = s.indexOf("'", i + 1);
      if (close < 0) throw new ShellParseError("unterminated single quote");
      i = close + 1;
      continue;
    }
    if (c === '"') {
      i = readDoubleQuoted(s, i + 1).end;
      continue;
    }
    if (c === "(") depth += 1;
    if (c === ")") {
      depth -= 1;
      if (depth === 0) return { body: s.slice(start, i), end: i + 1 };
    }
    i += 1;
  }
  throw new ShellParseError("unbalanced parenthesis");
};

/** Reads a double-quoted string starting after `"`; nested substitutions are collected. */
const readDoubleQuoted = (
  s: string,
  start: number,
  subs?: string[],
): { value: string; end: number } => {
  let value = "";
  let i = start;
  while (i < s.length) {
    const c = s[i] ?? "";
    if (c === '"') return { value, end: i + 1 };
    if (c === "\\") {
      const next = s[i + 1] ?? "";
      if ('"\\$`'.includes(next)) value += next;
      else if (next !== "\n") value += `\\${next}`;
      i += 2;
      continue;
    }
    if (c === "$" && s[i + 1] === "(") {
      if (s[i + 2] === "(") {
        const { end } = readParenBody(s, i + 3);
        if (s[end] !== ")") throw new ShellParseError("unbalanced arithmetic expansion");
        value += "$((…))";
        i = end + 1;
        continue;
      }
      const { body, end } = readParenBody(s, i + 2);
      subs?.push(body);
      value += "$(…)";
      i = end;
      continue;
    }
    if (c === "`") {
      const close = s.indexOf("`", i + 1);
      if (close < 0) throw new ShellParseError("unterminated backtick");
      subs?.push(s.slice(i + 1, close));
      value += "$(…)";
      i = close + 1;
      continue;
    }
    value += c;
    i += 1;
  }
  throw new ShellParseError("unterminated double quote");
};

/** Splits a line into tokens; substitution bodies are pushed to `subs`, heredoc bodies resolved. */
const tokenize = (s: string, subs: string[]): Token[] => {
  const tokens: Token[] = [];
  const pendingHeredocs: { quoted: boolean; delim: string; strip: boolean }[] = [];
  let word: string | undefined;
  let i = 0;
  const flush = () => {
    if (word !== undefined) tokens.push({ t: "word", v: word });
    word = undefined;
  };
  const readHeredocBodies = () => {
    // Called at a newline: each pending heredoc consumes lines up to its delimiter.
    for (const h of pendingHeredocs.splice(0)) {
      const lines: string[] = [];
      for (;;) {
        if (i > s.length) throw new ShellParseError(`heredoc ${h.delim} is not terminated`);
        const nl = s.indexOf("\n", i);
        const line = nl < 0 ? s.slice(i) : s.slice(i, nl);
        i = nl < 0 ? s.length + 1 : nl + 1;
        if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) break;
        lines.push(line);
        if (nl < 0) throw new ShellParseError(`heredoc ${h.delim} is not terminated`);
      }
      if (!h.quoted) readDoubleQuoted(`${lines.join("\n").replace(/"/g, '\\"')}"`, 0, subs);
    }
  };

  while (i < s.length) {
    const c = s[i] ?? "";
    if (c === "\n") {
      flush();
      tokens.push({ t: "op", v: ";" });
      i += 1;
      if (pendingHeredocs.length > 0) readHeredocBodies();
      continue;
    }
    if (c === " " || c === "\t") {
      flush();
      i += 1;
      continue;
    }
    if (c === "#" && word === undefined) {
      const nl = s.indexOf("\n", i);
      i = nl < 0 ? s.length : nl;
      continue;
    }
    if (c === "\\") {
      const next = s[i + 1];
      if (next === undefined) throw new ShellParseError("trailing backslash");
      if (next !== "\n") word = (word ?? "") + next;
      i += 2;
      continue;
    }
    if (c === "'") {
      const close = s.indexOf("'", i + 1);
      if (close < 0) throw new ShellParseError("unterminated single quote");
      word = (word ?? "") + s.slice(i + 1, close);
      i = close + 1;
      continue;
    }
    if (c === '"') {
      const { value, end } = readDoubleQuoted(s, i + 1, subs);
      word = (word ?? "") + value;
      i = end;
      continue;
    }
    if (c === "$" && s[i + 1] === "(") {
      if (s[i + 2] === "(") {
        const { end } = readParenBody(s, i + 3);
        if (s[end] !== ")") throw new ShellParseError("unbalanced arithmetic expansion");
        word = (word ?? "") + "$((…))";
        i = end + 1;
        continue;
      }
      const { body, end } = readParenBody(s, i + 2);
      subs.push(body);
      word = (word ?? "") + "$(…)";
      i = end;
      continue;
    }
    if (c === "`") {
      const close = s.indexOf("`", i + 1);
      if (close < 0) throw new ShellParseError("unterminated backtick");
      subs.push(s.slice(i + 1, close));
      word = (word ?? "") + "$(…)";
      i = close + 1;
      continue;
    }
    if ((c === "<" || c === ">") && s[i + 1] === "(" && word === undefined) {
      const { body, end } = readParenBody(s, i + 2);
      subs.push(body);
      tokens.push({ t: "word", v: "$(…)" });
      i = end;
      continue;
    }
    const rest = s.slice(i);
    const redir = word === undefined || /^\d+$/.test(word) ? REDIRECT.exec(rest) : null;
    if (redir !== null && !rest.startsWith("&&")) {
      const op = (word ?? "") + redir[0];
      word = undefined;
      i += redir[0].length;
      if (op.endsWith("<<") || op.endsWith("<<-")) {
        while (s[i] === " " || s[i] === "\t") i += 1;
        const m = /^(['"]?)([A-Za-z0-9_\-.]+)\1/.exec(s.slice(i));
        if (m === null) throw new ShellParseError("heredoc without a delimiter");
        pendingHeredocs.push({ quoted: m[1] !== "", delim: m[2] ?? "", strip: op.endsWith("-") });
        tokens.push({ t: "heredoc", quoted: m[1] !== "", delim: m[2] ?? "" });
        i += m[0].length;
      } else {
        tokens.push({ t: "redir", v: op });
      }
      continue;
    }
    if (c === "&" && s[i + 1] === "&") {
      flush();
      tokens.push({ t: "op", v: "&&" });
      i += 2;
      continue;
    }
    if (c === "|" && s[i + 1] === "|") {
      flush();
      tokens.push({ t: "op", v: "||" });
      i += 2;
      continue;
    }
    if (c === ";" || c === "|" || c === "&" || c === "(" || c === ")") {
      flush();
      tokens.push({ t: "op", v: c });
      i += 1;
      continue;
    }
    word = (word ?? "") + c;
    i += 1;
  }
  flush();
  if (pendingHeredocs.length > 0) throw new ShellParseError("heredoc is not terminated");
  return tokens;
};

/** Removes `A=b` assignments and wrapper programs (`sudo -u x`, `env -i`, `nice -n 5`, …). */
const unwrap = (argv: string[]): { argv: string[]; wrappers: string[] } => {
  const wrappers: string[] = [];
  let rest = [...argv];
  for (;;) {
    while (rest.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0] ?? "")) rest = rest.slice(1);
    const head = rest[0];
    if (head === undefined || !WRAPPERS.has(baseName(head))) break;
    wrappers.push(baseName(head));
    rest = rest.slice(1);
    // Options of the wrapper (and their values where they take one).
    while (rest.length > 0 && (rest[0] ?? "").startsWith("-")) {
      const opt = rest[0] ?? "";
      rest = rest.slice(1);
      if (/^-(u|g|n|s|k|I|L|P|E)$/.test(opt) && rest.length > 0) rest = rest.slice(1);
      if (opt === "--") break;
    }
    if (wrappers.at(-1) === "timeout" && rest.length > 0) rest = rest.slice(1); // the duration
  }
  return { argv: rest, wrappers };
};

export const baseName = (p: string): string => p.replace(/\\/g, "/").split("/").at(-1) ?? p;

/** Every simple command `input` would run, in order. Throws `ShellParseError` when unsure. */
export const parseShell = (input: string, depth = 0): SimpleCommand[] => {
  if (depth > MAX_DEPTH) throw new ShellParseError("commands nested too deeply");
  if (input.length > MAX_LENGTH) throw new ShellParseError("command is too long to check");
  const subs: string[] = [];
  const tokens = tokenize(input, subs);
  const commands: SimpleCommand[] = [];
  let argv: string[] = [];
  let redirects: Redirect[] = [];

  const end = () => {
    let words = argv;
    while (words.length > 0 && LEADING_KEYWORDS.has(words[0] ?? "")) words = words.slice(1);
    if (words.length === 1 && CLOSING_KEYWORDS.has(words[0] ?? "")) words = [];
    const first = words[0];
    if (
      first === "case" ||
      first === "function" ||
      (first ?? "").endsWith("()") ||
      first === "eval"
    ) {
      throw new ShellParseError(`cannot check a shell "${first ?? ""}" construct`);
    }
    if ((first === "for" || first === "select") && words.length > 0) words = [];
    if (words.length > 0 || redirects.length > 0) {
      const unwrapped = unwrap(words);
      const prog = unwrapped.argv[0];
      if (prog !== undefined && SHELLS.has(baseName(prog))) {
        // `-c`, also inside combined flags such as `-lc` or `-ec`.
        const c = unwrapped.argv.findIndex((x, n) => n > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(x));
        if (c > 0) {
          const script = unwrapped.argv[c + 1];
          if (script === undefined) throw new ShellParseError(`${prog} -c without a script`);
          commands.push(...parseShell(script, depth + 1));
        } else if (unwrapped.argv.length > 1) {
          throw new ShellParseError(`cannot check a script run by ${prog}`);
        }
      }
      commands.push({ argv: unwrapped.argv, wrappers: unwrapped.wrappers, redirects });
    }
    argv = [];
    redirects = [];
  };

  for (let k = 0; k < tokens.length; k += 1) {
    const tok = tokens[k];
    if (tok === undefined) continue;
    if (tok.t === "word") argv.push(tok.v);
    else if (tok.t === "op") {
      const next = tokens[k + 1];
      if (tok.v === "(" && argv.length > 0 && next?.t === "op" && next.v === ")") {
        throw new ShellParseError("cannot check a shell function definition");
      }
      end();
    } else if (tok.t === "heredoc") continue;
    else {
      const target = tokens[k + 1];
      if (target?.t !== "word") throw new ShellParseError(`redirection ${tok.v} without a target`);
      redirects.push({ op: tok.v, target: target.v });
      k += 1;
    }
  }
  end();
  for (const sub of subs) commands.push(...parseShell(sub, depth + 1));
  return commands;
};
