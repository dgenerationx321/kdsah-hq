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

/** Writes `daemon.json` atomically (temp file + rename) with owner-only permissions. */
export const writeDaemonFile = (path: string, data: DaemonJson): void => {
  const temp = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(DaemonJsonSchema.parse(data), null, 2)}\n`, {
    mode: 0o600,
  });
  try {
    renameSync(temp, path);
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
