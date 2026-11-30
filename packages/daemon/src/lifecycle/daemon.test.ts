import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonJsonSchema, HqError } from "@kdsah-hq/shared";
import { resolveHome, type HqHome } from "../home.js";
import { makeTempDir } from "../storage/sqlite/test-helpers.js";
import { startDaemon, type RunningDaemon } from "./daemon.js";
import { discoverDaemon } from "./discover.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanups.splice(0).reverse()) await step();
});

const freshHome = (): HqHome => {
  const temp = makeTempDir();
  cleanups.push(temp.cleanup);
  return resolveHome({ KDSAH_HQ_HOME: temp.dir });
};

const collect = (): { stream: Writable; text: () => string } => {
  const lines: string[] = [];
  return {
    stream: new Writable({
      write(chunk: unknown, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    }),
    text: () => lines.join(""),
  };
};

const start = async (home: HqHome, extra: { port?: number; logStream?: Writable } = {}) => {
  const daemon = await startDaemon({
    home,
    version: "0.1.0",
    port: 0,
    logStream: collect().stream,
    ...extra,
  });
  cleanups.push(() => daemon.stop("test cleanup"));
  return daemon;
};

const api = (
  daemon: RunningDaemon,
  path: string,
  init: RequestInit = {},
  token = daemon.localToken,
) =>
  fetch(`${daemon.url}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) },
  });

/** Raw request so the Host header can be forged (fetch does not allow that). */
const rawGet = (port: number, host: string, token: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/projects",
        headers: { host, authorization: `Bearer ${token}` },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end();
  });

/** Raw GET of an exact path with no token (fetch would normalise the path). */
const rawGetPath = (port: number, path: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, headers: { host: `127.0.0.1:${String(port)}` } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end();
  });

const deadPid = (): number => {
  const child = spawnSync(process.execPath, ["-e", ""]);
  return child.pid;
};

const expectHqError = async (promise: Promise<unknown>, code: string): Promise<HqError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HqError);
    expect((error as HqError).code).toBe(code);
    return error as HqError;
  }
  throw new Error(`expected ${code}`);
};

describe("daemon start", () => {
  it("listens on 127.0.0.1 only and advertises itself in daemon.json", async () => {
    const home = freshHome();
    const daemon = await start(home);
    expect(daemon.host).toBe("127.0.0.1");
    const info = DaemonJsonSchema.parse(JSON.parse(readFileSync(home.daemonJson, "utf8")));
    expect(info).toMatchObject({
      pid: process.pid,
      port: daemon.port,
      cliVersion: "0.1.0",
      localToken: daemon.localToken,
    });
    if (process.platform !== "win32") {
      expect(statSync(home.daemonJson).mode & 0o777).toBe(0o600);
      expect(statSync(home.root).mode & 0o777).toBe(0o700);
    }
    expect(existsSync(home.daemonLock)).toBe(true);
    expect(existsSync(home.globalDb)).toBe(true);
  });

  it("rotates both tokens on every start", async () => {
    const home = freshHome();
    const first = await start(home);
    const tokens = [first.localToken, first.browserToken];
    await first.stop();
    const second = await start(home);
    expect(second.localToken).not.toBe(tokens[0]);
    expect(second.browserToken).not.toBe(tokens[1]);
    expect(second.localToken).not.toBe(second.browserToken);
  });

  it("refuses a second daemon on the same machine", async () => {
    const home = freshHome();
    await start(home);
    const error = await expectHqError(start(home), "DAEMON_ALREADY_RUNNING");
    expect(error.fix).toMatch(/kdsah-hq stop/);
  });

  it("lets exactly one of two simultaneous starts win", async () => {
    const home = freshHome();
    const results = await Promise.allSettled([start(home), start(home)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect((rejected?.reason as HqError).code).toMatch(/DAEMON_(STARTING|ALREADY_RUNNING)/);
  });

  it("cleans up a lock and daemon.json left by a crashed daemon", async () => {
    const home = freshHome();
    const first = await start(home);
    await first.stop();
    const pid = deadPid();
    writeFileSync(
      home.daemonLock,
      JSON.stringify({ pid, nonce: "old", at: "2026-01-01T00:00:00.000Z" }),
    );
    writeFileSync(
      home.daemonJson,
      JSON.stringify({
        version: 1,
        pid,
        port: 1,
        startedAt: "2026-01-01T00:00:00.000Z",
        cliVersion: "0.0.1",
        localToken: "x".repeat(43),
      }),
    );
    const daemon = await start(home);
    expect(JSON.parse(readFileSync(home.daemonJson, "utf8"))).toMatchObject({
      pid: process.pid,
      port: daemon.port,
    });
  });

  it("reports a busy port plainly and leaves nothing behind", async () => {
    const home = freshHome();
    const blocker: Server = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) =>
          blocker.close(() => {
            resolve();
          }),
        ),
    );
    const address = blocker.address();
    if (address === null || typeof address === "string") throw new Error("no port");

    const error = await expectHqError(start(home, { port: address.port }), "PORT_IN_USE");
    expect(error.fix).toMatch(/--port/);
    expect(existsSync(home.daemonLock)).toBe(false);
    expect(existsSync(home.daemonJson)).toBe(false);
    await start(home);
  });
});

describe("daemon API guard", () => {
  it("needs a valid token on /api routes", async () => {
    const daemon = await start(freshHome());
    expect((await fetch(`${daemon.url}/api/projects`)).status).toBe(401);
    expect((await api(daemon, "/api/projects", {}, "wrong")).status).toBe(401);
    expect((await api(daemon, "/api/projects")).status).toBe(200);
    expect((await api(daemon, "/api/projects", {}, daemon.browserToken)).status).toBe(200);
    expect(await (await api(daemon, "/api/projects")).json()).toEqual([]);
  });

  it("refuses requests addressed to another host (DNS rebinding)", async () => {
    const daemon = await start(freshHome());
    expect(await rawGet(daemon.port, `127.0.0.1:${String(daemon.port)}`, daemon.localToken)).toBe(
      200,
    );
    expect(await rawGet(daemon.port, `localhost:${String(daemon.port)}`, daemon.localToken)).toBe(
      200,
    );
    expect(await rawGet(daemon.port, "evil.example", daemon.localToken)).toBe(403);
    expect(
      await rawGet(daemon.port, `evil.example:${String(daemon.port)}`, daemon.localToken),
    ).toBe(403);
  });

  it("cannot be bypassed with a percent-encoded path (review finding)", async () => {
    const daemon = await start(freshHome());
    for (const path of ["/%61pi/projects", "/api/%70rojects", "/API/projects", "//api/projects"]) {
      const status = await rawGetPath(daemon.port, path);
      expect(status, path).toBe(401);
    }
  });

  it("labels an oversized body REQUEST_TOO_LARGE", async () => {
    const daemon = await start(freshHome());
    const response = await api(daemon, "/api/daemon/shutdown", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(2 * 1024 * 1024) }),
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "REQUEST_TOO_LARGE" });
  });

  it("answers unknown routes with a NOT_FOUND body", async () => {
    const daemon = await start(freshHome());
    const response = await api(daemon, "/api/nope");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("daemon stop", () => {
  it("stops through the shutdown route for the CLI, removing daemon.json and the lock", async () => {
    const home = freshHome();
    const daemon = await start(home);
    expect(
      (await api(daemon, "/api/daemon/shutdown", { method: "POST" }, daemon.browserToken)).status,
    ).toBe(403);
    const response = await api(daemon, "/api/daemon/shutdown", { method: "POST" });
    expect(response.status).toBe(202);
    await daemon.stopped;
    expect(existsSync(home.daemonJson)).toBe(false);
    expect(existsSync(home.daemonLock)).toBe(false);
    expect(await discoverDaemon(home)).toEqual({ status: "none" });
  });

  it("is safe to call twice", async () => {
    const daemon = await start(freshHome());
    await Promise.all([daemon.stop(), daemon.stop()]);
    await daemon.stop();
  });
});

describe("discovery", () => {
  it("finds a running daemon and removes a daemon.json left by a dead process", async () => {
    const home = freshHome();
    const daemon = await start(home);
    expect(await discoverDaemon(home)).toMatchObject({
      status: "running",
      info: { port: daemon.port },
    });
    await daemon.stop();
    writeFileSync(
      home.daemonJson,
      JSON.stringify({
        version: 1,
        pid: deadPid(),
        port: 1,
        startedAt: "2026-01-01T00:00:00.000Z",
        cliVersion: "0.0.1",
        localToken: "x".repeat(43),
      }),
    );
    expect(await discoverDaemon(home)).toEqual({ status: "none" });
    expect(existsSync(home.daemonJson)).toBe(false);
  });
});

describe("daemon logs", () => {
  it("write daily files under ~/.kdsah-hq/logs without tokens or authorization headers", async () => {
    const home = freshHome();
    const daemon = await startDaemon({ home, version: "0.1.0", port: 0 });
    await api(daemon, "/api/projects");
    daemon.logger.port.info({ note: `leaked ${daemon.localToken} in text` }, "test line");
    await daemon.stop();
    const files = readdirSync(home.logsDir);
    expect(files).toEqual([expect.stringMatching(/^daemon-\d{4}-\d{2}-\d{2}\.log$/)]);
    const text = readFileSync(join(home.logsDir, files[0] ?? ""), "utf8");
    expect(text).toContain("daemon started");
    expect(text).toContain("[REDACTED]");
    expect(text).not.toContain(daemon.localToken);
    expect(text).not.toContain(daemon.browserToken);
    expect(text.toLowerCase()).not.toContain("bearer");
  });
});
