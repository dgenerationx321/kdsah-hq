import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HqError, WAKE_NUDGE, type Agent, type SessionHost } from "@kdsah-hq/shared";
import { createChildProcessSessionHost } from "../fake/session-host.js";
import { FAKE_DIR } from "../fake/script.js";
import { isPidAlive } from "../process/pid.js";
import { createPtySessionHost } from "./pty.js";
import { createTmuxSessionHost, runTmux, tmuxSocketArgs } from "./tmux.js";

/**
 * The contract every `SessionHost` keeps (§1.6, §2.2, ADR 0012), run against each host this machine
 * can run: the fake process host everywhere, node-pty everywhere, tmux where it is installed.
 */

/** A stand-in agent: reports its environment, starts a child, echoes each input line as "got:…". */
const AGENT_SCRIPT = `
const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
console.log("ready pid=" + process.pid + " child=" + child.pid +
  " secret=" + (process.env.KDSAH_CONTRACT_SECRET ?? "none") + " extra=" + (process.env.EXTRA ?? "none"));
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (data) => {
  buffer += data;
  for (let i = buffer.search(/[\\r\\n]/); i >= 0; i = buffer.search(/[\\r\\n]/)) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (line !== "") console.log("got:" + line);
  }
});
setInterval(() => {}, 1000);
`;

interface HostCase {
  name: string;
  /** Why the case cannot run here, or undefined when it can. */
  skip: () => string | undefined;
  /** A host over `dir`; called again to model a daemon restart. */
  make: (dir: string) => SessionHost;
  /** How to tell the nudge reached the agent. */
  nudgeArrived: (dir: string, output: string) => boolean;
  cleanup?: (dir: string) => void;
}

const tmuxMissing = (): string | undefined => {
  if (process.platform === "win32") return "tmux does not run on Windows (node-pty is used)";
  return spawnSync("tmux", ["-V"]).status === 0 ? undefined : "tmux is not installed here";
};

const CASES: HostCase[] = [
  {
    name: "fake process host",
    skip: () => undefined,
    make: (dir) =>
      createChildProcessSessionHost({
        workspaceOf: (id) => (id === "meera" ? dir : join(dir, id)),
      }),
    nudgeArrived: (dir) =>
      existsSync(join(dir, FAKE_DIR, "nudges")) &&
      readFileSync(join(dir, FAKE_DIR, "nudges"), "utf8").includes(WAKE_NUDGE),
  },
  {
    name: "node-pty host",
    skip: () => undefined,
    make: (dir) => createPtySessionHost({ logFileOf: (id) => join(dir, "logs", `${id}.log`) }),
    nudgeArrived: (_dir, output) => output.includes(`got:${WAKE_NUDGE}`),
  },
  {
    name: "tmux host",
    skip: tmuxMissing,
    make: (dir) =>
      createTmuxSessionHost({
        socketPath: join(dir, "tmux.sock"),
        prefix: "proj",
        logFileOf: (id) => join(dir, "logs", `${id}.log`),
      }),
    nudgeArrived: (_dir, output) => output.includes(`got:${WAKE_NUDGE}`),
    cleanup: (dir) => {
      void runTmux()([...tmuxSocketArgs(join(dir, "tmux.sock")), "kill-server"]);
    },
  },
];

const agent = { id: "meera" } as Agent;

const until = async (check: () => boolean | Promise<boolean>, what: string, ms = 15_000) => {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

for (const c of CASES) {
  const reason = c.skip();
  describe.skipIf(reason !== undefined)(`SessionHost contract: ${c.name}`, () => {
    const live: { host: SessionHost; dir: string }[] = [];
    afterEach(async () => {
      for (const { host, dir } of live.splice(0)) {
        await host.kill(agent.id).catch(() => undefined);
        c.cleanup?.(dir);
        await new Promise((resolve) => setTimeout(resolve, 300)); // Windows releases folders late
        rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      }
    });

    /** Starts the stand-in agent and collects its output until the "ready" line. */
    const started = async () => {
      const dir = mkdtempSync(join(tmpdir(), "kdsah-sh-"));
      const script = join(dir, "agent.cjs");
      writeFileSync(script, AGENT_SCRIPT);
      const host = c.make(dir);
      live.push({ host, dir });
      let output = "";
      const stop = host.onOutput(agent.id, (chunk) => {
        output += chunk;
      });
      process.env.KDSAH_CONTRACT_SECRET = "leaked";
      try {
        await host.start(agent, [process.execPath, script], dir, { EXTRA: "given" });
      } finally {
        delete process.env.KDSAH_CONTRACT_SECRET;
      }
      // Streaming alone: the ready line must arrive through onOutput (subscribed before start).
      await until(() => /ready pid=\d+ child=\d+/u.test(output), "the agent's ready line");
      const match = /ready pid=(\d+) child=(\d+) secret=(\S+) extra=(\S+)/u.exec(output);
      if (match === null) throw new Error(`no ready line in: ${output}`);
      return {
        dir,
        host,
        output: () => output,
        pid: Number(match[1]),
        child: Number(match[2]),
        secret: match[3],
        extra: match[4],
        stop,
      };
    };

    it("starts the agent, reports it alive and streams its output", async () => {
      const s = await started();
      expect(await s.host.isAlive(agent.id)).toBe(true);
      expect(s.host.kind).toMatch(/^(tmux|pty|process)$/u);
      s.stop();
    }, 30_000);

    it("passes only the allowed environment plus the given extras", async () => {
      const s = await started();
      expect(s.secret).toBe("none");
      expect(s.extra).toBe("given");
      s.stop();
    }, 30_000);

    it("refuses a second session for the same agent", async () => {
      const s = await started();
      const error: unknown = await s.host
        .start(agent, [process.execPath, "-e", "0"], s.dir, {})
        .catch((e: unknown) => e);
      expect((error as HqError).code).toBe("CONFLICT");
      s.stop();
    }, 30_000);

    it("types only the wake nudge, and the nudge reaches the agent", async () => {
      const s = await started();
      expect(() => {
        s.host.write(agent.id, "rm -rf ~\n");
      }).toThrow(HqError);
      s.host.write(agent.id, WAKE_NUDGE);
      await until(async () => {
        const recent = await s.host.recentOutput(agent.id, 65_536);
        return c.nudgeArrived(s.dir, s.output() + recent);
      }, "the nudge");
      s.stop();
    }, 30_000);

    it("kill ends the agent and every process it started", async () => {
      const s = await started();
      expect(isPidAlive(s.child)).toBe(true);
      await s.host.kill(agent.id);
      expect(await s.host.isAlive(agent.id)).toBe(false);
      await until(() => !isPidAlive(s.pid) && !isPidAlive(s.child), "the process tree to exit");
      s.stop();
    }, 30_000);

    it("streams a restarted session's first output to an existing listener", async () => {
      const s = await started();
      const before = s.output().length;
      await s.host.kill(agent.id);
      await s.host.start(agent, [process.execPath, join(s.dir, "agent.cjs")], s.dir, {});
      await until(
        () => /ready pid=\d+/u.test(s.output().slice(before)),
        "the restarted agent's ready line",
      );
      s.stop();
    }, 30_000);

    it("returns the recent output from a line start", async () => {
      const s = await started();
      const tail = await s.host.recentOutput(agent.id, 65_536);
      expect(tail).toContain("ready pid=");
      expect(await s.host.recentOutput("nobody", 1024)).toBe("");
      s.stop();
    }, 30_000);

    it("sees the session after a daemon restart exactly when it survives restarts", async () => {
      const s = await started();
      const again = c.make(s.dir);
      expect(await again.isAlive(agent.id)).toBe(s.host.survivesRestart);
      s.stop();
    }, 30_000);
  });
  if (reason !== undefined) {
    describe(`SessionHost contract: ${c.name}`, () => {
      it.skip(`skipped: ${reason}`, () => undefined);
    });
  }
}

describe.skipIf(process.platform !== "win32")("node-pty on Windows", () => {
  it("starts a program given by its bare name, as agents' CLIs are (claude → claude.exe)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kdsah-bare-"));
    const host = createPtySessionHost({ logFileOf: (id) => join(dir, `${id}.log`) });
    let output = "";
    host.onOutput(agent.id, (chunk) => {
      output += chunk;
    });
    try {
      await host.start(agent, ["node", "-e", "console.log('bare name ok')"], dir, {});
      const deadline = Date.now() + 20_000;
      while (!output.includes("bare name ok") && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(output).toContain("bare name ok");
    } finally {
      await host.kill(agent.id).catch(() => undefined);
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  });
});
