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
];

/** The allowed part of this process's environment plus `extra` (which wins on a clash). */
export const agentEnvironment = (extra: Record<string, string>): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const key of ALLOWED_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...extra };
};
