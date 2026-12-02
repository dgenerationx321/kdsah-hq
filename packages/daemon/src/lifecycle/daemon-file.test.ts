import { describe, expect, it } from "vitest";
import { renameRetrying } from "./daemon-file.js";

/** Windows briefly locks files (antivirus, indexer): the daemon.json rename retries instead of failing. */

const failing = (codes: string[]) => {
  const calls: string[] = [];
  const rename = (from: string, to: string): void => {
    calls.push(`${from}->${to}`);
    const code = codes.shift();
    if (code !== undefined) throw Object.assign(new Error(code), { code });
  };
  return { calls, rename };
};

describe("renameRetrying", () => {
  it("retries while the target is busy, then succeeds", () => {
    const { calls, rename } = failing(["EPERM", "EBUSY", "EACCES"]);
    renameRetrying("a.tmp", "a", rename, true);
    expect(calls).toHaveLength(4);
  });

  it("gives up after a few tries and throws the last error", () => {
    const { calls, rename } = failing(Array.from({ length: 20 }, () => "EPERM"));
    expect(() => {
      renameRetrying("a.tmp", "a", rename, true);
    }).toThrow("EPERM");
    expect(calls).toHaveLength(8);
  });

  it("outside Windows, throws permission errors at once", () => {
    const { calls, rename } = failing(["EPERM"]);
    expect(() => {
      renameRetrying("a.tmp", "a", rename, false);
    }).toThrow("EPERM");
    expect(calls).toHaveLength(1);
  });

  it("throws other errors at once", () => {
    const { calls, rename } = failing(["ENOENT"]);
    expect(() => {
      renameRetrying("a.tmp", "a", rename, true);
    }).toThrow("ENOENT");
    expect(calls).toHaveLength(1);
  });
});
