/**
 * The only parts of the daemon's environment an agent process gets: what a program needs to run
 * (PATH, home and temp folders, Windows system paths, locale). Secrets never reach an agent's
 * environment (CLAUDE.md); anything else must be passed explicitly by the caller.
 */
const ALLOWED_ENV = [
  "PATH",
  "Path",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "TMP",
  "TEMP",
  "TMPDIR",
  "SystemRoot",
  "SYSTEMROOT",
  "SystemDrive",
  "WINDIR",
  "ComSpec",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
];

/** The allowed part of this process's environment plus `extra` (which wins on a clash). */
export const agentEnvironment = (extra: Record<string, string>): Record<string, string> => {
  const env: Record<string, string> = {};
  // Windows variable names ignore case: copy each once (node-pty does not merge duplicates).
  const seen = new Set<string>();
  for (const key of ALLOWED_ENV) {
    const id = process.platform === "win32" ? key.toUpperCase() : key;
    const value = process.env[key];
    if (value === undefined || seen.has(id)) continue;
    seen.add(id);
    env[key] = value;
  }
  return { ...env, ...extra };
};
