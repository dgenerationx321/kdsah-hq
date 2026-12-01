import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HqError, type Agent } from "@kdsah-hq/shared";
import { EXITED_FILE, FAKE_DIR } from "./script.js";
import {
  agentEnvironment,
  createChildProcessSessionHost,
  procStatIsExited,
} from "./session-host.js";

/** Review of PR #12: session host safety. */

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    const host = createChildProcessSessionHost({ workspaceOf: () => dir });
    await host.kill("meera");
    // On Windows a killed process keeps its working folder open until it has fully exited.
    const deadline = Date.now() + 10_000;
    while ((await host.isAlive("meera")) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // ...and Windows releases the folder a moment after that.
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-host-"));
  dirs.push(dir);
  mkdirSync(join(dir, FAKE_DIR), { recursive: true });
  return dir;
};

const agent = { id: "meera" } as Agent;

/** Alive as the session host sees it: a zombie (exited, not yet reaped) counts as gone. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
  if (process.platform !== "linux") return true;
  try {
    return !procStatIsExited(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
  } catch {
    return false; // gone between the two checks
  }
};
const node = (code: string): string[] => [process.execPath, "-e", code];

const waitFor = async (check: () => boolean, ms = 15_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

describe("procStatIsExited", () => {
  it.each([
    ["1234 (node) S 1 1234", false],
    ["1234 (node) R 1 1234", false],
    ["1234 (node) Z 1 1234", true],
    ["1234 (node) X 1 1234", true],
    ["1234 (my (odd) name) Z 1 1234", true],
    ["1234 (Z) S 1 1234", false],
  ])("%s → %s", (stat, exited) => {
    expect(procStatIsExited(stat)).toBe(exited);
  });
});

describe("agent environment", () => {
  it("passes only what a program needs, never the daemon's secrets", () => {
    process.env.KDSAH_TEST_SECRET_TOKEN = "do-not-leak";
    try {
      const env = agentEnvironment({ EXTRA: "1" });
      expect(env).not.toHaveProperty("KDSAH_TEST_SECRET_TOKEN");
      expect(env.EXTRA).toBe("1");
      expect(Object.keys(env).some((k) => k.toUpperCase() === "PATH")).toBe(true);
    } finally {
      delete process.env.KDSAH_TEST_SECRET_TOKEN;
    }
  });

  it("is what the agent process actually sees", async () => {
    const dir = workspace();
    process.env.KDSAH_TEST_SECRET_TOKEN = "do-not-leak";
    try {
      const host = createChildProcessSessionHost({ workspaceOf: () => dir });
      await host.start(
        agent,
        node("require('fs').writeFileSync('env.json', JSON.stringify(process.env))"),
        dir,
        {},
      );
      await waitFor(() => existsSync(join(dir, "env.json")));
    } finally {
      delete process.env.KDSAH_TEST_SECRET_TOKEN;
    }
    await waitFor(() => readFileSync(join(dir, "env.json"), "utf8").endsWith("}"));
    expect(readFileSync(join(dir, "env.json"), "utf8")).not.toContain("do-not-leak");
  });
});

describe("child-process session host", () => {
  it("never takes a reused pid for an agent that reported it finished", async () => {
    const dir = workspace();
    // The recorded pid is alive (it is this test process), but the agent wrote that it exited.
    writeFileSync(
      join(dir, FAKE_DIR, "pid"),
      JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
    );
    const host = createChildProcessSessionHost({ workspaceOf: () => dir });
    try {
      expect(await host.isAlive("meera")).toBe(true);
      writeFileSync(join(dir, FAKE_DIR, EXITED_FILE), String(process.pid));
      expect(await host.isAlive("meera")).toBe(false);
      await host.kill("meera"); // must not signal the unrelated live process
    } finally {
      rmSync(join(dir, FAKE_DIR, "pid")); // so cleanup never signals this test process either
    }
  });

  it("refuses to start a second session for a running agent", async () => {
    const dir = workspace();
    const host = createChildProcessSessionHost({ workspaceOf: () => dir });
    await host.start(agent, node("setInterval(() => {}, 1000)"), dir, {});
    const error: unknown = await host.start(agent, node(""), dir, {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HqError);
    expect((error as HqError).code).toBe("CONFLICT");
  });

  it("kill ends every process the agent started, not only the agent", async () => {
    const dir = workspace();
    const host = createChildProcessSessionHost({ workspaceOf: () => dir });
    // The agent starts a long-running child (like a shell or a dev server) and records its pid.
    const script = [
      "const { spawn } = require('child_process');",
      "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "require('fs').writeFileSync('child.pid', String(c.pid));",
      "setInterval(() => {}, 1000);",
    ].join(";");
    await host.start(agent, node(script), dir, {});
    await waitFor(() => existsSync(join(dir, "child.pid")));
    const childPid = Number(readFileSync(join(dir, "child.pid"), "utf8"));
    try {
      expect(alive(childPid)).toBe(true);
      await host.kill("meera");
      await waitFor(() => !alive(childPid), 10_000);
      expect(await host.isAlive("meera")).toBe(false);
    } finally {
      try {
        process.kill(childPid); // never leak it if the test fails (it would hold the folder)
      } catch {
        // already gone
      }
    }
  });

  it("kill forces an agent that ignores SIGTERM", async () => {
    const dir = workspace();
    const host = createChildProcessSessionHost({ workspaceOf: () => dir });
    await host.start(
      agent,
      node(
        "process.on('SIGTERM', () => {}); require('fs').writeFileSync('up', ''); setInterval(() => {}, 1000)",
      ),
      dir,
      {},
    );
    await waitFor(() => existsSync(join(dir, "up")));
    await host.kill("meera");
    expect(await host.isAlive("meera")).toBe(false);
  });

  it("rejects a command that cannot start instead of crashing the daemon", async () => {
    const dir = workspace();
    const host = createChildProcessSessionHost({ workspaceOf: () => dir });
    const error: unknown = await host
      .start(agent, ["kdsah-no-such-binary-xyz"], dir, {})
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HqError);
    expect((error as HqError).message).toMatch(/Could not start agent meera/);
  });

  it("does not trust a pid recorded before the machine last booted", async () => {
    const dir = workspace();
    writeFileSync(join(dir, FAKE_DIR, "pid"), JSON.stringify({ pid: process.pid, startedAt: 0 }));
    expect(await createChildProcessSessionHost({ workspaceOf: () => dir }).isAlive("meera")).toBe(
      false,
    );
  });

  it("delivers output across polls, including multibyte text, and survives a recreated log", async () => {
    const dir = workspace();
    const host = createChildProcessSessionHost({ workspaceOf: () => dir });
    const log = join(dir, FAKE_DIR, "output.log");
    writeFileSync(log, "");
    let seen = "";
    const stop = host.onOutput("meera", (chunk) => {
      seen += chunk;
    });
    const hindi = Buffer.from("नमस्ते\n", "utf8");
    writeFileSync(log, hindi.subarray(0, 4), { flag: "a" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    writeFileSync(log, hindi.subarray(4), { flag: "a" });
    await waitFor(() => seen.includes("नमस्ते"));
    writeFileSync(log, "after\n");
    await waitFor(() => seen.includes("after"));
    stop();
    expect(seen).not.toContain("�");
  });
});

describe("kill", () => {
  it("resolves only after the process has exited, so a new session can start at once", async () => {
    const dir = workspace();
    const host = createChildProcessSessionHost({ workspaceOf: () => dir });
    await host.start(agent, node("setInterval(() => {}, 1000)"), dir, {});
    await host.kill("meera");
    expect(await host.isAlive("meera")).toBe(false);
    await host.start(agent, node("setInterval(() => {}, 1000)"), dir, {});
    expect(await host.isAlive("meera")).toBe(true);
  });
});
