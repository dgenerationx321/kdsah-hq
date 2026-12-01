/**
 * Path handling for the guards, independent of the host OS (core does no I/O): Windows and POSIX
 * spellings are normalised to forward slashes and `.`/`..` are resolved lexically, so the same rules
 * give the same answer everywhere (ADR 0009).
 */

/** How paths are spelled and compared on the agent's machine. */
export interface PathStyle {
  /** The user's home folder (`~` and `$HOME` expand to it). */
  home: string;
  /** Windows: drive letters, `\\?\` and UNC forms, Git Bash `/c/…`, trailing dots, `::$DATA`. */
  windows: boolean;
  /** Windows and default macOS file systems compare names case-insensitively. */
  caseInsensitive: boolean;
}

/** `C:\a\b` → `c:/a/b`: forward slashes, a lowercase drive letter, no trailing slash. */
export const normaliseSlashes = (p: string): string => {
  let out = p.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (/^[A-Za-z]:/.test(out)) out = out.charAt(0).toLowerCase() + out.slice(1);
  if (out.length > 1 && out.endsWith("/") && !/^[a-z]:\/$/.test(out)) out = out.slice(0, -1);
  return out;
};

/** Windows-only spellings mapped to their plain form; undefined for forms HQ will not interpret. */
const windowsForm = (p: string): string | undefined => {
  let out = p.replace(/\\/g, "/");
  if (/^\/\/[?.]\//.test(out)) {
    out = out.slice(4); // \\?\C:\… and \\.\C:\…
    if (!/^[a-zA-Z]:\//.test(out)) return undefined; // Volume{GUID}, GLOBALROOT…: not interpreted
  }
  if (out.startsWith("//")) return undefined; // UNC share: never a workspace path
  // 8.3 short names (`KDSAH-~1`) can name any folder; HQ does not guess which.
  if (out.split("/").some((seg) => /~\d/.test(seg))) return undefined;
  const msys = /^\/([a-zA-Z])(\/|$)/.exec(out); // Git Bash /c/Users/…
  if (msys !== null) out = `${msys[1] ?? ""}:/${out.slice(3)}`;
  // Windows ignores trailing dots and spaces in names and `::$DATA` stream suffixes.
  out = out
    .split("/")
    .map((seg) => seg.replace(/::\$[A-Za-z_]+$/, "").replace(/[. ]+$/, (m) => (seg === m ? m : "")))
    .join("/");
  return out;
};

const isAbsolute = (p: string): boolean => p.startsWith("/") || /^[a-z]:\//.test(p);

/** Resolves `.` and `..` lexically; undefined if `..` climbs above the root. */
const resolveDots = (p: string): string | undefined => {
  const absolute = isAbsolute(p);
  const drive = /^[a-z]:\//.test(p) ? p.slice(0, 2) : "";
  const body = drive === "" ? p : p.slice(2);
  const parts: string[] = [];
  for (const part of body.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) {
        if (absolute) return undefined;
        parts.push("..");
      } else if (parts.at(-1) === "..") parts.push("..");
      else parts.pop();
    } else parts.push(part);
  }
  return absolute ? `${drive}/${parts.join("/")}` : parts.join("/");
};

/** True if a path still contains something HQ cannot resolve (`$VAR`, `~user`, a glob). */
export const isUnresolved = (raw: string): boolean => /\$|^~[^/]/.test(raw.trim());

/**
 * An absolute, normalised path for `raw` as seen from `cwd`, with `~` and `$HOME` expanded; undefined
 * if it cannot be resolved (another variable, `~user`, a UNC share).
 */
export const absolutePath = (
  raw: string,
  cwd: string,
  style?: PathStyle,
  /** The text was quoted, so `$` and `~` are plain characters. */
  literal = false,
): string | undefined => {
  let p = raw.trim();
  if (p === "") return undefined;
  if (style !== undefined) {
    // `~` is always taken as home (the cautious reading); `$HOME` only where `$` expands.
    const home = literal ? /^~(?=\/|\\|$)/ : /^(\$HOME|\$\{HOME\}|~)(?=\/|\\|$)/;
    p = p.replace(home, () => style.home);
  }
  if (!literal && isUnresolved(p)) return undefined;
  // Other names for the same files: Linux /proc links and /dev/fd, the macOS data volume.
  if (/^\/(proc\/[^/]+\/(root|cwd|fd|exe|map_files)|dev\/fd)(\/|$)/.test(p)) return undefined;
  p = p.replace(/^\/System\/Volumes\/Data(?=\/)/, "");
  if (style?.windows === true) {
    const w = windowsForm(p);
    if (w === undefined) return undefined;
    p = w;
  }
  p = normaliseSlashes(p);
  const joined = isAbsolute(p) ? p : `${normaliseSlashes(cwd)}/${p}`;
  return resolveDots(joined);
};

/**
 * Where `raw` points relative to `root`: a root-relative path (`src/a.ts`, or `""` for the root
 * itself), or `outside` (which includes paths HQ cannot resolve).
 */
export const relativeTo = (
  raw: string,
  cwd: string,
  root: string,
  caseInsensitive: boolean,
  style?: PathStyle,
): { inside: true; rel: string } | { inside: false } => {
  const abs = absolutePath(raw, cwd, style);
  const base = absolutePath(root, "/", style);
  if (abs === undefined || base === undefined) return { inside: false };
  const cmp = (s: string) => (caseInsensitive ? s.toLowerCase() : s);
  if (cmp(abs) === cmp(base)) return { inside: true, rel: "" };
  const prefix = base.endsWith("/") ? base : `${base}/`;
  if (!cmp(abs).startsWith(cmp(prefix))) return { inside: false };
  return { inside: true, rel: abs.slice(prefix.length) };
};

/** True if `raw` (from `cwd`) is `dir` or inside it. */
export const isWithin = (
  raw: string,
  cwd: string,
  dir: string,
  caseInsensitive: boolean,
  style?: PathStyle,
): boolean => relativeTo(raw, cwd, dir, caseInsensitive, style).inside;
