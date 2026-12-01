/**
 * Path handling for the guards, independent of the host OS (core does no I/O): Windows and POSIX
 * spellings are normalised to forward slashes and `.`/`..` are resolved lexically, so the same rules
 * give the same answer everywhere.
 */

/** `C:\a\b` → `c:/a/b` style: forward slashes, a lowercase drive letter, no trailing slash. */
export const normaliseSlashes = (p: string): string => {
  let out = p.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (/^[A-Za-z]:/.test(out)) out = out.charAt(0).toLowerCase() + out.slice(1);
  if (out.length > 1 && out.endsWith("/") && !/^[a-z]:\/$/.test(out)) out = out.slice(0, -1);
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

/** An absolute, normalised path for `raw` as seen from `cwd`, or undefined if it cannot be resolved. */
export const absolutePath = (raw: string, cwd: string): string | undefined => {
  const p = normaliseSlashes(raw.trim());
  if (p === "") return undefined;
  if (p === "~" || p.startsWith("~/")) return undefined; // a home path: never inside a workspace
  const joined = isAbsolute(p) ? p : `${normaliseSlashes(cwd)}/${p}`;
  return resolveDots(joined);
};

/**
 * Where `raw` points relative to `root`: a workspace-relative path (`src/a.ts`, or `""` for the root
 * itself), or `outside`. `caseInsensitive` matches Windows and default macOS file systems.
 */
export const relativeTo = (
  raw: string,
  cwd: string,
  root: string,
  caseInsensitive: boolean,
): { inside: true; rel: string } | { inside: false } => {
  const abs = absolutePath(raw, cwd);
  const base = absolutePath(root, "/");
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
): boolean => relativeTo(raw, cwd, dir, caseInsensitive).inside;
