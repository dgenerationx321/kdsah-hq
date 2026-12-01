import { HqError } from "@kdsah-hq/shared";

/** Names the session host already controls, or that would change how an agent's runtime behaves. */
const RESERVED = new Set([
  "PATH",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "TMP",
  "TEMP",
  "TMPDIR",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
]);

/** Names that look like they carry a secret; secrets never reach an agent's environment (CLAUDE.md). */
const SECRET_LIKE =
  /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|SESSION|COOKIE|(^|_)O?AUTH(_|$)|(^|_)PAT($|_)|(^|_)DSN$|DATABASE_URL|CONNECTION_STRING)/i;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Checks the extra environment a runtime asks to give its agent sessions. HQ's own variables (`HQ_*`)
 * are set by the supervisor only, runtime-controlling names are refused, and so is anything named like
 * a secret.
 */
export const validateSessionEnv = (env: Readonly<Record<string, string>>): void => {
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    const reason = !NAME.test(key)
      ? "is not a valid variable name"
      : upper.startsWith("HQ_")
        ? "is reserved for HQ"
        : RESERVED.has(upper)
          ? "is controlled by the session host"
          : SECRET_LIKE.test(key)
            ? "looks like a secret, and secrets never reach an agent's environment"
            : undefined;
    if (reason !== undefined) {
      throw new HqError("VALIDATION_FAILED", `Agent session variable ${key} ${reason}`, {
        fix: "Remove it from the agent runtime's sessionEnv.",
      });
    }
  }
};
