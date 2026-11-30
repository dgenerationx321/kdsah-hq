import type { DaemonJson } from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";
import { readDaemonFile, removeDaemonFileIfOwned } from "./daemon-file.js";
import { isPidAlive } from "./pid.js";

export type Discovery =
  | { status: "running"; info: DaemonJson }
  | { status: "unresponsive"; info: DaemonJson }
  | { status: "none" };

/** Authenticated ping: the daemon answers `GET /api/projects` with this start's local token. */
export const pingDaemon = async (info: DaemonJson, timeoutMs = 1_000): Promise<boolean> => {
  try {
    const response = await fetch(`http://127.0.0.1:${String(info.port)}/api/projects`, {
      headers: { authorization: `Bearer ${info.localToken}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok;
  } catch {
    return false;
  }
};

/**
 * Finds the running daemon (§1.4 "any later run finds the daemon"). A `daemon.json` left by a dead
 * process is removed. A live pid that does not answer is reported, not touched.
 */
export const discoverDaemon = async (home: HqHome): Promise<Discovery> => {
  const info = readDaemonFile(home.daemonJson);
  if (info === undefined) return { status: "none" };
  if (!isPidAlive(info.pid)) {
    // Only the file that was read: a new daemon may have written a fresh one meanwhile.
    removeDaemonFileIfOwned(home.daemonJson, info.localToken);
    return { status: "none" };
  }
  return (await pingDaemon(info)) ? { status: "running", info } : { status: "unresponsive", info };
};
