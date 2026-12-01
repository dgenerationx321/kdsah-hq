import { ShellParseError } from "./shell-error.js";

/** The shell tokenizer behind `parseShell` (ADR 0009): words, operators, redirections, heredocs. */

export interface Word {
  t: "word";
  v: string;
  /** Contains an unquoted `*`, `?`, `[` or `{` (the shell would expand it). */
  glob: boolean;
  /** Contains a `$` the shell would expand (unquoted or in double quotes); single-quoted `$` is text. */
  dynamic: boolean;
}
interface Heredoc {
  t: "heredoc";
  quoted: boolean;
  delim: string;
  strip: boolean;
  body?: string;
}
export type Token = Word | { t: "op"; v: string } | { t: "redir"; v: string } | Heredoc;

/** Reads a `$(…)` / `<(…)` body starting after its `(`; returns the body and the index after `)`. */
export const readParenBody = (s: string, start: number): { body: string; end: number } => {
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
): { value: string; end: number; dollar: boolean } => {
  let value = "";
  let dollar = false;
  let i = start;
  while (i < s.length) {
    const c = s[i] ?? "";
    if (c === '"') return { value, end: i + 1, dollar };
    if (c === "$") dollar = true;
    if (c === "\\") {
      const next = s[i + 1] ?? "";
      if ('"\\$`'.includes(next)) value += next;
      else if (next !== "\n") value += `\\${next}`;
      i += 2;
      continue;
    }
    if (c === "$" && s[i + 1] === "(") {
      if (s[i + 2] === "(") {
        const { body, end } = readParenBody(s, i + 3);
        if (s[end] !== ")") throw new ShellParseError("unbalanced arithmetic expansion");
        if (subs !== undefined) collectSubstitutions(body, subs);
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

/** Finds `$(…)` and backtick substitutions inside unquoted heredoc text. */
const collectSubstitutions = (text: string, subs: string[]): void => {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\\") {
      i += 1;
      continue;
    }
    if (text[i] === "$" && text[i + 1] === "(" && text[i + 2] !== "(") {
      const { body, end } = readParenBody(text, i + 2);
      subs.push(body);
      i = end - 1;
    } else if (text[i] === "`") {
      const close = text.indexOf("`", i + 1);
      if (close < 0) throw new ShellParseError("unterminated backtick in heredoc");
      subs.push(text.slice(i + 1, close));
      i = close;
    }
  }
};

/** Splits a line into tokens; substitution bodies are pushed to `subs`, heredoc bodies filled in. */
export const tokenize = (s: string, subs: string[]): Token[] => {
  const tokens: Token[] = [];
  const pending: Heredoc[] = [];
  let word: string | undefined;
  let glob = false;
  let dynamic = false;
  let i = 0;
  const append = (text: string, unquoted = false, expands = false) => {
    if (unquoted && /[*?[{]/.test(text)) glob = true;
    if (unquoted && word === undefined && text.startsWith("~")) dynamic = true; // tilde expansion
    if (expands || (unquoted && text.includes("$"))) dynamic = true;
    word = (word ?? "") + text;
  };
  const flush = () => {
    if (word !== undefined) tokens.push({ t: "word", v: word, glob, dynamic });
    word = undefined;
    glob = false;
    dynamic = false;
  };
  const readHeredocBodies = () => {
    for (const h of pending.splice(0)) {
      const lines: string[] = [];
      for (;;) {
        if (i >= s.length) throw new ShellParseError(`heredoc ${h.delim} is not terminated`);
        const nl = s.indexOf("\n", i);
        const line = nl < 0 ? s.slice(i) : s.slice(i, nl);
        i = nl < 0 ? s.length : nl + 1;
        if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) break;
        lines.push(line);
      }
      h.body = lines.join("\n");
      if (!h.quoted) collectSubstitutions(h.body, subs);
    }
  };

  while (i < s.length) {
    const c = s[i] ?? "";
    if (c === "\n") {
      flush();
      tokens.push({ t: "op", v: ";" });
      i += 1;
      if (pending.length > 0) readHeredocBodies();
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
      if (next !== "\n") append(next);
      i += 2;
      continue;
    }
    if (c === "'") {
      const close = s.indexOf("'", i + 1);
      if (close < 0) throw new ShellParseError("unterminated single quote");
      append(s.slice(i + 1, close));
      i = close + 1;
      continue;
    }
    if (c === "$" && s[i + 1] === "'") {
      throw new ShellParseError("$'…' quoting is not supported; use plain quotes");
    }
    if (c === '"') {
      const { value, end, dollar } = readDoubleQuoted(s, i + 1, subs);
      append(value, false, dollar);
      i = end;
      continue;
    }
    if (c === "$" && s[i + 1] === "(") {
      if (s[i + 2] === "(") {
        const { body, end } = readParenBody(s, i + 3);
        if (s[end] !== ")") throw new ShellParseError("unbalanced arithmetic expansion");
        collectSubstitutions(body, subs);
        append("$((…))", false, true);
        i = end + 1;
        continue;
      }
      const { body, end } = readParenBody(s, i + 2);
      subs.push(body);
      append("$(…)", false, true);
      i = end;
      continue;
    }
    if (c === "`") {
      const close = s.indexOf("`", i + 1);
      if (close < 0) throw new ShellParseError("unterminated backtick");
      subs.push(s.slice(i + 1, close));
      append("$(…)", false, true);
      i = close + 1;
      continue;
    }
    if ((c === "<" || c === ">") && s[i + 1] === "(") {
      flush();
      const { body, end } = readParenBody(s, i + 2);
      subs.push(body);
      tokens.push({ t: "word", v: "$(…)", glob: false, dynamic: true });
      i = end;
      continue;
    }
    // `<` and `>` are operators wherever they appear outside quotes; a word made only of digits
    // right before them is a file-descriptor number (`2>err.log`), anything else is its own word.
    if (c === "<" || c === ">" || (c === "&" && s[i + 1] === ">")) {
      const fd = word !== undefined && /^\d+$/.test(word) ? word : "";
      if (fd === "") flush();
      else {
        word = undefined;
        glob = false;
        dynamic = false;
      }
      const m = /^(?:&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<>|<&|<)/.exec(s.slice(i));
      const raw = m?.[0] ?? c;
      const op = fd + raw;
      i += raw.length;
      if (op.endsWith("<<") || op.endsWith("<<-")) {
        while (s[i] === " " || s[i] === "\t") i += 1;
        const hm = /^(['"]?)([A-Za-z0-9_\-.]+)\1/.exec(s.slice(i));
        if (hm === null) throw new ShellParseError("heredoc without a delimiter");
        const h: Heredoc = {
          t: "heredoc",
          quoted: hm[1] !== "",
          delim: hm[2] ?? "",
          strip: op.endsWith("-"),
        };
        pending.push(h);
        tokens.push(h);
        i += hm[0].length;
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
    append(c, true);
    i += 1;
  }
  flush();
  if (pending.length > 0) throw new ShellParseError("heredoc is not terminated");
  return tokens;
};
