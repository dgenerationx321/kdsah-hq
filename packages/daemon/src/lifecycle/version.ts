import { HqError } from "@kdsah-hq/shared";

const parts = (version: string): number[] =>
  (version.split(/[-+]/, 1)[0] ?? "").split(".").map((part) => Number.parseInt(part, 10) || 0);

/** Compares `x.y.z` versions (pre-release tags ignored): negative, zero or positive. */
export const compareVersions = (a: string, b: string): number => {
  const [left, right] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

/** A CLI newer than the running daemon asks for a restart (§1.4 lifecycle step 3). */
export const checkDaemonVersion = (daemonVersion: string, cliVersion: string): void => {
  if (compareVersions(cliVersion, daemonVersion) > 0) {
    throw new HqError(
      "DAEMON_OUTDATED",
      `The running daemon is version ${daemonVersion}, older than this CLI (${cliVersion})`,
      { fix: "Restart it: npx kdsah-hq stop, then npx kdsah-hq" },
    );
  }
};
