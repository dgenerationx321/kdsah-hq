import { existsSync, statSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { HqError } from "@kdsah-hq/shared";

/** What node-pty (ConPTY) can start directly; `.cmd`/`.bat` need cmd.exe and its quoting rules. */
const RUNNABLE = [".exe", ".com"];
const SCRIPTS = [".cmd", ".bat"];

const isFile = (path: string): boolean => {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * The full path of a command on Windows, found the way a shell would: a bare name such as `claude` is
 * looked up in each PATH folder with `.exe` or `.com` (ConPTY looks for the bare name only, and fails
 * with "File not found"). A path is taken as given. Only an npm-style `.cmd`/`.bat` shim found:
 * a plain error, since ConPTY cannot run it without cmd.exe (ADR 0012, ADR 0016).
 */
export const resolveWindowsExecutable = (file: string, env: Record<string, string>): string => {
  if (isAbsolute(file) || file.includes("\\") || file.includes("/")) return file;
  const pathVar = env.PATH ?? env.Path ?? env.path ?? "";
  // Only absolute folders, with surrounding quotes removed (Windows allows a quoted entry): a relative
  // entry such as "." would make the daemon's current folder — maybe a repository — a place to run from.
  const dirs = pathVar
    .split(";")
    .map((d) => d.trim().replace(/^"(.*)"$/u, "$1"))
    .filter((d) => d !== "" && isAbsolute(d));
  const ext = extname(file).toLowerCase();
  const names = RUNNABLE.includes(ext) ? [file] : RUNNABLE.map((e) => `${file}${e}`);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (isFile(candidate)) return candidate;
    }
  }
  // A runnable .exe anywhere on PATH wins over a .cmd shim earlier on PATH: ConPTY cannot run the shim.
  const shim = dirs
    .flatMap((dir) => SCRIPTS.map((e) => join(dir, `${file}${e}`)))
    .find((candidate) => isFile(candidate));
  if (shim !== undefined) {
    throw new HqError("PREREQUISITE_MISSING", `${file} is installed only as a script (${shim})`, {
      fix: `Install ${file}'s native Windows version (an .exe), so HQ can run it in a terminal.`,
    });
  }
  throw new HqError("PREREQUISITE_MISSING", `${file} was not found on PATH`, {
    fix: `Install ${file}, or make sure its folder is on PATH, then start HQ again.`,
  });
};
