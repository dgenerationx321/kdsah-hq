import { join } from "node:path";
import type { SessionHost } from "@kdsah-hq/shared";
import { createPtySessionHost } from "./pty.js";
import { createTmuxSessionHost, tmuxSocketFor } from "./tmux.js";

export { agentEnvironment } from "./env.js";
export { assertWakeNudge } from "./nudge.js";
export { createPtySessionHost } from "./pty.js";
export { createTmuxSessionHost, tmuxSocketFor, tmuxVersionOk } from "./tmux.js";

/**
 * The session host for this OS (§1.6): tmux on macOS and Linux (agents survive a daemon restart),
 * node-pty on Windows (agents stop with the daemon). Logs go to `<logsDir>/<agentId>.log`.
 */
export const createDefaultSessionHost = (options: {
  /** HQ's home folder (`~/.kdsah-hq`): the tmux socket lives there. */
  hqRoot: string;
  /** The project id: tmux session names are prefixed with it. */
  projectId: string;
  /** Where this project's session logs go. */
  logsDir: string;
  platform?: NodeJS.Platform;
  onError?: (error: unknown, agentId: string) => void;
}): SessionHost => {
  const logFileOf = (agentId: string): string => join(options.logsDir, `${agentId}.log`);
  const onError = options.onError === undefined ? {} : { onError: options.onError };
  return (options.platform ?? process.platform) === "win32"
    ? createPtySessionHost({ logFileOf, ...onError })
    : createTmuxSessionHost({
        socketPath: tmuxSocketFor(options.hqRoot),
        prefix: options.projectId,
        logFileOf,
        ...onError,
      });
};
