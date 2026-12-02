import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { DaemonJsonSchema, type DaemonJson } from "@kdsah-hq/shared";

/** Reads `daemon.json`; a missing or invalid file reads as "no daemon advertised". */
export const readDaemonFile = (path: string): DaemonJson | undefined => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  try {
    const result = DaemonJsonSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
};

/** Windows refuses a rename while another program (antivirus, indexer, a reader) holds the target. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_TRIES = 8;

/** Sleeps synchronously: `daemon.json` is written once, during start-up, by synchronous code. */
const pause = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * `rename`, retried with a short back-off (about 0.7 s in all) while Windows reports the target busy.
 * Elsewhere these codes are real permission errors and are thrown at once.
 */
export const renameRetrying = (
  from: string,
  to: string,
  rename: (from: string, to: string) => void = renameSync,
  windows: boolean = process.platform === "win32",
): void => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!windows || !TRANSIENT.has(code) || attempt >= RENAME_TRIES) throw error;
      pause(25 * attempt);
    }
  }
};

/** Writes `daemon.json` atomically (temp file + rename) with owner-only permissions. */
export const writeDaemonFile = (path: string, data: DaemonJson): void => {
  const temp = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(DaemonJsonSchema.parse(data), null, 2)}\n`, {
    mode: 0o600,
  });
  try {
    renameRetrying(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
};

/** Removes `daemon.json` only if it still describes this daemon start (identified by its token). */
export const removeDaemonFileIfOwned = (path: string, localToken: string): void => {
  if (readDaemonFile(path)?.localToken === localToken) rmSync(path, { force: true });
};

export const removeDaemonFile = (path: string): void => {
  rmSync(path, { force: true });
};
