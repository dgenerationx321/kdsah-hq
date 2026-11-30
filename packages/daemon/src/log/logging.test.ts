import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeTempDir } from "../storage/sqlite/test-helpers.js";
import { DailyFileStream } from "./daily-file-stream.js";
import { createLogger } from "./logger.js";
import { createSecretRegistry } from "./secret-registry.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const step of cleanups.splice(0)) step();
});

const setup = (startAt: string) => {
  const temp = makeTempDir();
  cleanups.push(temp.cleanup);
  let now = new Date(startAt);
  const clock = { now: () => now };
  const secrets = createSecretRegistry();
  const stream = new DailyFileStream({
    dir: temp.dir,
    name: "daemon",
    clock,
    secrets,
    keepDays: 14,
  });
  cleanups.push(() => stream.destroy());
  const logger = createLogger({ stream, clock });
  return {
    dir: temp.dir,
    secrets,
    logger,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
    read: (day: string) => readFileSync(join(temp.dir, `daemon-${day}.log`), "utf8"),
  };
};

describe("daily log files", () => {
  it("write JSON lines into one file per UTC day", () => {
    const t = setup("2026-11-30T23:59:00.000Z");
    t.logger.port.info({ n: 1 }, "before midnight");
    t.setNow("2026-12-01T00:00:01.000Z");
    t.logger.port.info({ n: 2 }, "after midnight");
    expect(readdirSync(t.dir).sort()).toEqual(["daemon-2026-11-30.log", "daemon-2026-12-01.log"]);
    const line: unknown = JSON.parse(t.read("2026-12-01").trim());
    expect(line).toMatchObject({ msg: "after midnight", n: 2, time: "2026-12-01T00:00:01.000Z" });
  });

  it("delete files older than the retention period, and nothing else", () => {
    const t = setup("2026-11-30T10:00:00.000Z");
    writeFileSync(join(t.dir, "daemon-2026-11-01.log"), "old\n");
    writeFileSync(join(t.dir, "daemon-2026-11-20.log"), "recent\n");
    writeFileSync(join(t.dir, "other-2020-01-01.log"), "not ours\n");
    t.logger.port.info("rotate now");
    expect(readdirSync(t.dir).sort()).toEqual([
      "daemon-2026-11-20.log",
      "daemon-2026-11-30.log",
      "other-2020-01-01.log",
    ]);
  });
});

describe("log redaction", () => {
  it("replaces secret fields wherever they sit", () => {
    const t = setup("2026-11-30T10:00:00.000Z");
    t.logger.port.info(
      {
        token: "tok-value-123",
        agent: { localToken: "local-value-123", tokenHash: "hash-value-123" },
        req: {
          headers: { authorization: "Bearer header-value-123", cookie: "c=cookie-value-123" },
        },
        password: "pw-value-123",
      },
      "fields",
    );
    const text = t.read("2026-11-30");
    for (const value of [
      "tok-value",
      "local-value",
      "hash-value",
      "header-value",
      "cookie-value",
      "pw-value",
    ]) {
      expect(text).not.toContain(value);
    }
    expect(text).toContain("[REDACTED]");
  });

  it("replaces registered secret values even inside free text", () => {
    const t = setup("2026-11-30T10:00:00.000Z");
    t.secrets.add("sk-live-abcdef123456");
    t.logger.port.warn(
      { detail: "key sk-live-abcdef123456 rejected" },
      "upstream said sk-live-abcdef123456",
    );
    const text = t.read("2026-11-30");
    expect(text).not.toContain("sk-live-abcdef123456");
    expect(text.match(/\[REDACTED\]/g)).toHaveLength(2);
  });

  it("ignores values too short to be secrets, so ordinary words survive", () => {
    const registry = createSecretRegistry();
    registry.add("abc");
    expect(registry.redact("abc def")).toBe("abc def");
  });
});
