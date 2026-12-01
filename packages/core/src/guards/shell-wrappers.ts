import { ShellParseError } from "./shell-error.js";
import { baseName } from "./shell-words.js";

/** Wrapper programs and package runners, and how each takes its options (ADR 0009). */

export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * How each wrapper program takes its options: `value` options consume the next word (or an attached
 * `=value`), `flags` take none, `positional` words follow the options before the wrapped command.
 * An option not listed here is refused: an unknown option might take a value and hide the real
 * command behind it (ADR 0009).
 */
interface WrapperSpec {
  value: readonly string[];
  flags: readonly string[];
  positional?: number;
  /** The wrapped command's arguments are not all on the line (`xargs` adds some from its input). */
  unknownArgs?: boolean;
  /** Options whose value is a shell script to read as well. */
  script?: readonly string[];
}

const W = (value: string[], flags: string[], extra: Partial<WrapperSpec> = {}): WrapperSpec => ({
  value,
  flags,
  ...extra,
});

const WRAPPER_SPECS: Readonly<Record<string, WrapperSpec>> = {
  sudo: W(
    ["-u", "-g", "-C", "-D", "-h", "-p", "-U", "-r", "-t", "-T", "--user", "--group"],
    ["-E", "-H", "-n", "-k", "-b", "-A", "-S", "--preserve-env"],
  ),
  doas: W(["-u", "-C"], ["-n"]),
  time: W(
    ["-o", "-f", "--output", "--format"],
    ["-p", "-v", "-a", "-q", "--portability", "--verbose", "--append", "--quiet"],
  ),
  nohup: W([], []),
  command: W([], ["-p"]),
  builtin: W([], []),
  exec: W(["-a"], ["-c", "-l"]),
  nice: W(["-n", "--adjustment"], []),
  env: W(["-u", "--unset"], ["-i", "-0", "-v", "--ignore-environment", "--null", "--debug"], {
    script: ["-S", "--split-string"],
  }),
  xargs: W(
    [
      "-a",
      "--arg-file",
      "-d",
      "--delimiter",
      "-E",
      "-I",
      "-L",
      "-n",
      "--max-args",
      "-P",
      "--max-procs",
      "-s",
      "--max-chars",
    ],
    [
      "-0",
      "--null",
      "-r",
      "--no-run-if-empty",
      "-t",
      "--verbose",
      "-x",
      "--exit",
      "-o",
      "--open-tty",
    ],
    { unknownArgs: true },
  ),
  stdbuf: W(["-i", "-o", "-e", "--input", "--output", "--error"], []),
  timeout: W(
    ["-s", "--signal", "-k", "--kill-after"],
    ["--preserve-status", "--foreground", "-v", "--verbose"],
    { positional: 1 },
  ),
  setsid: W([], ["-c", "-f", "-w", "--ctty", "--fork", "--wait"]),
  watch: W(
    ["-n", "--interval", "-q", "--equexit"],
    [
      "-d",
      "--differences",
      "-g",
      "--chgexit",
      "-t",
      "--no-title",
      "-x",
      "--exec",
      "-e",
      "--errexit",
      "-p",
      "--precise",
      "-c",
      "--color",
      "-b",
      "--beep",
    ],
  ),
  ionice: W(["-c", "--class", "-n", "--classdata"], ["-t", "--ignore"]),
  chronic: W([], ["-e", "-v"]),
  unbuffer: W([], ["-p"]),
  "cross-env": W([], []),
  npx: W(
    ["-p", "--package"],
    ["-y", "--yes", "--no", "--no-install", "--ignore-existing", "-q", "--quiet"],
    { script: ["-c", "--call"] },
  ),
  bunx: W(["-p", "--package"], ["--bun", "--silent"]),
};

/** Package-manager runners spelled as two words (`pnpm exec cmd`). */
const RUNNERS: Readonly<Record<string, WrapperSpec>> = {
  "pnpm exec": W(
    ["-C", "--dir", "--filter", "-F", "--workspace-concurrency"],
    ["-r", "--recursive", "--parallel", "--no-bail", "--shell-mode", "-c"],
  ),
  "pnpm dlx": W(["--package"], ["--silent"]),
  "npm exec": W(
    ["-p", "--package", "-w", "--workspace"],
    ["-y", "--yes", "--no", "--ws", "--workspaces", "--include-workspace-root"],
    { script: ["-c", "--call"] },
  ),
  "yarn exec": W([], []),
  "yarn dlx": W(["-p", "--package"], ["-q", "--quiet"]),
  "uv run": W(
    ["--with", "--python", "-p", "--project", "--package", "--group", "--extra"],
    [
      "--no-sync",
      "--frozen",
      "--locked",
      "--isolated",
      "--no-project",
      "-q",
      "--quiet",
      "--all-extras",
    ],
  ),
  "poetry run": W([], ["-q", "--quiet", "--no-interaction"]),
  "bundle exec": W([], ["--keep-file-descriptors"]),
  "pipx run": W(["--spec", "--python"], ["--no-cache"]),
};

export interface Unwrapped {
  argv: string[];
  wrappers: string[];
  assignments: string[];
  scripts: string[];
  unknownArgs: boolean;
}

/** Reads one wrapper's options per its spec; returns the words after them. */
const takeOptions = (
  name: string,
  spec: WrapperSpec,
  rest: string[],
  scripts: string[],
): string[] => {
  let words = rest;
  while (words.length > 0 && (words[0] ?? "").startsWith("-")) {
    const opt = words[0] ?? "";
    words = words.slice(1);
    if (opt === "--") break;
    const eq = opt.indexOf("=");
    const name0 = eq > 0 ? opt.slice(0, eq) : opt;
    if (spec.script?.includes(name0)) {
      const script = eq > 0 ? opt.slice(eq + 1) : words[0];
      if (script === undefined) throw new ShellParseError(`${name} ${opt} without a script`);
      scripts.push(script);
      if (eq < 0) words = words.slice(1);
      continue;
    }
    if (spec.value.includes(name0)) {
      if (eq < 0) words = words.slice(1);
      continue;
    }
    // Short options with an attached value (`-oL`, `-n5`) or numeric niceness (`nice -5`).
    const short = /^-([a-zA-Z])(.+)$/.exec(opt);
    if (short !== null && spec.value.includes(`-${short[1] ?? ""}`)) continue;
    if (name === "nice" && /^-\d+$/.test(opt)) continue;
    if (spec.flags.includes(name0)) continue;
    throw new ShellParseError(`HQ does not know the ${name} option ${opt}`);
  }
  for (let p = 0; p < (spec.positional ?? 0); p += 1) words = words.slice(1);
  return words;
};

/** Removes assignments, wrapper programs and runners (`sudo -u x`, `pnpm exec`, `xargs -0`…). */
export const unwrap = (argv: string[]): Unwrapped => {
  const wrappers: string[] = [];
  const assignments: string[] = [];
  const scripts: string[] = [];
  let unknownArgs = false;
  let rest = [...argv];
  for (;;) {
    while (rest.length > 0 && ASSIGNMENT.test(rest[0] ?? "")) {
      assignments.push(rest[0] ?? "");
      rest = rest.slice(1);
    }
    const head = rest[0] === undefined ? undefined : baseName(rest[0]);
    if (head === undefined) break;
    const runner = `${head} ${rest[1] ?? ""}`;
    const spec = RUNNERS[runner] ?? WRAPPER_SPECS[head];
    if (spec === undefined) break;
    const name = RUNNERS[runner] === undefined ? head : runner;
    wrappers.push(name);
    rest = rest.slice(name.split(" ").length);
    rest = takeOptions(name, spec, rest, scripts);
    if (spec.unknownArgs === true) unknownArgs = true;
  }
  return { argv: rest, wrappers, assignments, scripts, unknownArgs };
};
