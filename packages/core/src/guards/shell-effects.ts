import type { GuardContext } from "./checks.js";
import { gitInvocation } from "./git.js";
import { baseName, type SimpleCommand } from "./shell.js";

/** What a shell command does to files and the network, read from its arguments (ADR 0009). */

/** Programs that leave the Lite sandbox's reach or tamper with the machine (§1.6, §1.8). */
export const LITE_DENY = new Set([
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
  "dig",
  "nslookup",
  "host",
  "busybox",
  "nmap",
]);
export const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
export const NET_PROGS = new Set(["curl", "wget", "http", "https", "xh", "aria2c", "httpie"]);
export const PKG_PROGS = new Set(["npm", "pnpm", "yarn", "npx", "pip", "pip3", "uv", "bun"]);
/** Flags that send a request somewhere other than the URL on the command line. */
export const NET_REDIRECT_FLAGS =
  /^(--resolve|--connect-to|-K|--config|-x|--proxy|--preproxy|--doh-url|-i|--input-file|-e|--execute)(=|$)/;
export const INTERPRETERS = new Set([
  "python",
  "python3",
  "node",
  "deno",
  "bun",
  "perl",
  "ruby",
  "php",
  "awk",
  "gawk",
  "mawk",
  "lua",
  "tclsh",
]);
/** Environment variables that change what a command (git above all) really does. */
export const DANGEROUS_ENV =
  /^(GIT_[A-Z_]*|LD_[A-Z_]+|DYLD_[A-Z_]+|BASH_ENV|ENV|PATH|NODE_OPTIONS|PERL5OPT|PERL5LIB|PYTHONSTARTUP|PYTHONPATH|RUBYOPT|SHELLOPTS|PROMPT_COMMAND|IFS|SSH_ASKPASS|CURL_HOME|WGETRC|HOME)$/;
export const DECLARERS = new Set([
  "export",
  "declare",
  "typeset",
  "readonly",
  "local",
  "alias",
  "unset",
  "set",
]);
const WRITE_ALL_ARGS = new Set([
  "rm",
  "rmdir",
  "touch",
  "truncate",
  "unlink",
  "shred",
  "chmod",
  "chgrp",
  "chown",
  "tee",
]);
const COPY_LIKE = new Set(["cp", "mv", "install", "ln"]);
export const READ_PROGS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "bat",
  "base64",
  "xxd",
  "od",
  "hexdump",
  "strings",
  "sort",
  "uniq",
  "wc",
  "diff",
  "cmp",
  "file",
  "source",
  ".",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "awk",
  "sed",
  "cut",
  "tr",
  "jq",
  "yq",
  "gzip",
  "zip",
  "tar",
  "cp",
  "mv",
  "nl",
  "tac",
  "rev",
  "iconv",
]);

export const programOf = (cmd: SimpleCommand, ctx: GuardContext): string => {
  const raw = cmd.argv[0] === undefined ? "" : baseName(cmd.argv[0]);
  const prog = ctx.paths.windows ? raw.replace(/\.(exe|cmd|bat|com)$/i, "") : raw;
  return ctx.paths.caseInsensitive ? prog.toLowerCase() : prog;
};

export const nonFlags = (args: readonly string[]): string[] =>
  args.filter((a) => !a.startsWith("-"));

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
    out.push(
      ...plain.filter((a) => !(prog === "chmod" && /^[ugoa]*[+-=][rwxXst]*$|^\d{3,4}$/.test(a))),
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
    const inPlace = args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith("--in-place"));
    if (inPlace) {
      const script = args.some(
        (a) => a === "-e" || a === "--expression" || a.startsWith("--expression="),
      );
      out.push(...(script ? plain : plain.slice(1)));
    }
  }
  if (NET_PROGS.has(prog))
    out.push(...valueOf(["-o", "--output", "-O", "--output-document"]).filter((p) => p !== "-"));
  if (prog === "tar" && args.some((a) => /^-?[a-zA-Z]*x/.test(a) || a === "--extract")) {
    const dir = valueOf(["-C", "--directory"]);
    out.push(dir.length > 0 ? `${dir[0] ?? ""}/x` : "./x");
  }
  if (prog === "unzip") {
    const dir = valueOf(["-d"]);
    out.push(dir.length > 0 ? `${dir[0] ?? ""}/x` : "./x");
  }
  const git = gitInvocation(cmd);
  if (git !== undefined && ["checkout", "restore", "rm", "mv"].includes(git.sub)) {
    const dash = git.args.indexOf("--");
    const paths =
      dash >= 0 ? git.args.slice(dash + 1) : git.sub === "checkout" ? [] : nonFlags(git.args);
    out.push(...paths.filter((p) => !(git.sub === "restore" && p.startsWith("--"))));
  }
  return out;
};

/** The paths a command names that may be read. */
export const namedOf = (cmd: SimpleCommand): string[] => [
  ...cmd.argv.slice(1).flatMap((x) => (x.includes("=") ? [x, x.slice(x.indexOf("=") + 1)] : [x])),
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
