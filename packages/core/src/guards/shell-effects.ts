import type { GuardContext } from "./checks.js";
import { gitInvocation } from "./git.js";
import { baseName, type SimpleCommand } from "./shell.js";
import {
  COPY_LIKE,
  NET_PROGS,
  NET_READ_OPTS,
  NET_REDIRECTS,
  NET_VALUE_OPTS,
  NET_WRITE_OPTS,
  set,
  WRITE_ALL_ARGS,
} from "./shell-programs.js";

export {
  DECLARERS,
  INTERPRETERS,
  LITE_DENY,
  NET_PROGS,
  PKG_PROGS,
  READ_PROGS,
  SHELLS,
} from "./shell-programs.js";

/** What a shell command does to files and the network, read from its arguments (ADR 0009). */

export const programOf = (cmd: SimpleCommand, ctx: GuardContext): string => {
  const raw = cmd.argv[0] === undefined ? "" : baseName(cmd.argv[0]);
  const prog = ctx.paths.windows ? raw.replace(/\.(exe|cmd|bat|com)$/i, "") : raw;
  return ctx.paths.caseInsensitive ? prog.toLowerCase() : prog;
};

export const nonFlags = (args: readonly string[]): string[] =>
  args.filter((a) => !a.startsWith("-"));

/** A network program's URLs, files it reads and writes, and any refused option it uses. */
export const netArgs = (
  prog: string,
  args: readonly string[],
): { urls: string[]; reads: string[]; writes: string[]; refused?: string; globbing: boolean } => {
  const values = NET_VALUE_OPTS[prog] ?? set();
  const redirects = NET_REDIRECTS[prog] ?? set();
  const urls: string[] = [];
  const reads: string[] = [];
  const writes: string[] = [];
  let refused: string | undefined;
  let globbing = prog === "curl";
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (a === "-g" || a === "--globoff") globbing = false;
    if (!a.startsWith("-") || a === "-") {
      urls.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name =
      a.startsWith("--") && eq > 0
        ? a.slice(0, eq)
        : a.slice(0, a.startsWith("--") ? undefined : 2);
    if (redirects.has(name)) refused ??= name;
    if (!values.has(name)) continue;
    const attached = a.startsWith("--")
      ? eq > 0
        ? a.slice(eq + 1)
        : undefined
      : a.length > 2
        ? a.slice(2)
        : undefined;
    const value = attached ?? args[i + 1];
    if (attached === undefined) i += 1;
    if (value === undefined) continue;
    if (name === "--url") urls.push(value);
    if (NET_READ_OPTS.has(name)) reads.push(value);
    if (NET_WRITE_OPTS.has(name) && value !== "-") writes.push(value);
    if (name === "-P" || name === "--directory-prefix") writes.push(`${value}/x`);
    // `-d @file`, `-F name=@file`, `--data-binary @file` read the file.
    const at = value.indexOf("@");
    if (at >= 0 && (at === 0 || value[at - 1] === "=" || value[at - 1] === "<"))
      reads.push(value.slice(at + 1));
    if (value.startsWith("<")) reads.push(value.slice(1));
  }
  return refused === undefined
    ? { urls, reads, writes, globbing }
    : { urls, reads, writes, refused, globbing };
};

/** sed / perl -i: the script(s) and the files edited in place. */
export const sedArgs = (
  prog: string,
  args: readonly string[],
): { scripts: string[]; files: string[]; inPlace: boolean } => {
  const scripts: string[] = [];
  const files: string[] = [];
  let inPlace = false;
  let explicitScript = false;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (a === "-e" || a === "--expression" || (prog === "sed" && a === "-f")) {
      explicitScript = true;
      if (a !== "-f") scripts.push(args[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (a.startsWith("--expression=")) {
      explicitScript = true;
      scripts.push(a.slice(13));
      continue;
    }
    if (a.startsWith("--in-place") || /^-[a-zA-Z]*i/.test(a)) {
      inPlace = true;
      if (prog === "perl" && a.endsWith("e")) {
        explicitScript = true;
        scripts.push(args[i + 1] ?? "");
        i += 1;
      } else if (args[i + 1] === "" && (a === "-i" || a.endsWith("i"))) i += 1; // BSD sed: -i ''
      continue;
    }
    if (prog === "perl" && /^-[a-zA-Z]*e$/.test(a)) {
      explicitScript = true;
      scripts.push(args[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (a.startsWith("-")) continue;
    if (!explicitScript && scripts.length === 0) {
      scripts.push(a);
      explicitScript = true;
      continue;
    }
    files.push(a);
  }
  return { scripts, files, inPlace };
};

/** The paths a shell command writes, and folders it writes into (judged as `folder/x`). */
export const writesOf = (cmd: SimpleCommand, prog: string): string[] => {
  const out = cmd.redirects
    .filter((r) => r.op.includes(">") && !(r.op.endsWith(">&") && /^\d$/.test(r.target)))
    .map((r) => r.target);
  const args = cmd.argv.slice(1);
  const plain = nonFlags(args);
  const valueOf = (names: string[]): string[] =>
    args.flatMap((a, i) => {
      for (const n of names) {
        if (a === n) return args[i + 1] === undefined ? [] : [args[i + 1] ?? ""];
        if (n.startsWith("--") && a.startsWith(`${n}=`)) return [a.slice(n.length + 1)];
      }
      return [];
    });
  if (WRITE_ALL_ARGS.has(prog)) {
    // Both ends of a link are judged as writes: a link may point HQ's files into the task's folder.
    out.push(
      ...plain.filter((a) => !(prog === "chmod" && /^[ugoa]*[+\-=][rwxXst]*$|^\d{3,4}$/.test(a))),
    );
    out.push(
      ...args
        .filter((a) => a.startsWith("--append=") || a.startsWith("--output="))
        .map((a) => a.slice(a.indexOf("=") + 1)),
    );
  }
  if (COPY_LIKE.has(prog)) {
    const dirs = valueOf(["-t", "--target-directory"]);
    if (dirs.length > 0) out.push(...dirs.map((d) => `${d}/x`));
    else if (prog === "mv") out.push(...plain);
    else out.push(...plain.slice(-1));
  }
  if (prog === "dd") out.push(...args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
  if (prog === "sed" || prog === "perl") {
    const sed = sedArgs(prog, args);
    if (sed.inPlace) out.push(...sed.files);
  }
  if (NET_PROGS.has(prog)) out.push(...netArgs(prog, args).writes);
  if (prog === "tar" && args.some((a) => /^-?[a-zA-Z]*x/.test(a) || a === "--extract")) {
    const dir = valueOf(["-C", "--directory"]);
    out.push(dir.length > 0 ? `${dir[0] ?? ""}/x` : "./x");
  }
  if (prog === "unzip") {
    const dir = valueOf(["-d"]);
    out.push(dir.length > 0 ? `${dir[0] ?? ""}/x` : "./x");
  }
  if (
    prog === "find" &&
    args.some((a) => a === "-delete" || a.startsWith("-fprint") || a === "-fls")
  ) {
    const firstExpr = args.findIndex((a) => a.startsWith("-") || a === "(" || a === "!");
    const roots = firstExpr < 0 ? args : args.slice(0, firstExpr);
    out.push(...(roots.length === 0 ? ["."] : roots).map((r) => `${r}/x`));
    out.push(...valueOf(["-fprint", "-fprint0", "-fprintf", "-fls"]));
  }
  const git = gitInvocation(cmd);
  if (git !== undefined && ["checkout", "restore", "rm", "mv"].includes(git.sub)) {
    const dash = git.args.indexOf("--");
    const positional = nonFlags(git.args);
    const paths =
      dash >= 0
        ? git.args.slice(dash + 1)
        : git.sub === "checkout"
          ? positional.slice(1) // `git checkout <rev> <path>…`; one word alone switches branch
          : positional;
    out.push(...paths);
  }
  return out;
};

/** The paths a command names that may be read, including values glued to short flags (`-F/x`). */
export const namedOf = (cmd: SimpleCommand): string[] => [
  ...cmd.argv.slice(1).flatMap((x) => {
    const parts = [x];
    if (x.includes("=")) parts.push(x.slice(x.indexOf("=") + 1));
    const glued = /^-[a-zA-Z](.+)$/.exec(x)?.[1];
    if (glued !== undefined) parts.push(glued.replace(/^[@=<]/, ""));
    return parts.map((p) => p.replace(/^@/, ""));
  }),
  ...cmd.redirects.map((r) => r.target),
];

/** The folders a recursive reader walks (undefined: the command is not recursive). */
export const recursiveRoots = (cmd: SimpleCommand, prog: string): string[] | undefined => {
  const args = cmd.argv.slice(1);
  const plain = nonFlags(args);
  const flagged = (re: RegExp, long: string) =>
    args.some((a) => (/^-[a-zA-Z]+$/.test(a) && re.test(a)) || a === long);
  switch (prog) {
    case "grep":
    case "egrep":
    case "fgrep": {
      if (!flagged(/[rR]/, "--recursive")) return undefined;
      const explicitPattern = args.some(
        (a) => a === "-e" || a === "-f" || a.startsWith("--regexp"),
      );
      return explicitPattern ? plain : plain.slice(1);
    }
    case "rg":
    case "ag":
      return plain.slice(1);
    case "find":
    case "tree":
    case "du":
    case "fd": {
      const firstExpr = args.findIndex((a) => a.startsWith("-") || a === "(" || a === "!");
      return firstExpr < 0 ? args : args.slice(0, firstExpr);
    }
    case "cp":
    case "zip":
    case "chmod":
      return flagged(/[rRa]/, "--recursive")
        ? plain.slice(0, prog === "cp" ? -1 : undefined)
        : undefined;
    case "tar":
      return args.some((a) => /^-?[a-zA-Z]*c/.test(a) || a === "--create")
        ? plain.slice(1)
        : undefined;
    default:
      return undefined;
  }
};
