import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitCredentialBin, writeTokenFile } from "@kdsah-hq/adapters-agent";
import { runGit } from "@kdsah-hq/adapters-git";
import type { HqEvent, RegisterProjectResult } from "@kdsah-hq/shared";
import { mintAgentToken } from "../../agents/tokens.js";
import { fixtureEvent } from "../../testing/agent-world.js";
import { createHarness } from "../../testing/harness.js";
import { createLiteSandbox } from "./adapter.js";

let h = createHarness();
const dirs: string[] = [];
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const GH_TOKEN = "ghp_" + "r".repeat(36); // kdsah-hq:allow-secret test data

/** A daemon with a project whose origin is https://github.com/acme/shop.git and agent meera. */
const setup = async () => {
  const daemon = await h.daemon(h.home());
  const repo = await h.repo("shop", "https://github.com/acme/shop.git");
  const { project } = (await (
    await h.api(daemon, "/api/projects", { body: { path: repo } })
  ).json()) as RegisterProjectResult;
  const { token, tokenHash } = mintAgentToken();
  const runtime = daemon.registry.runtime(project.id);
  runtime.store.append(
    fixtureEvent("agent.hired", { agentId: "meera", name: "Meera", tokenHash }),
    {
      actor: "hq",
    },
  );
  const ask = (body: unknown, bearer = token) =>
    fetch(`${daemon.url}/agent/git-credential`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { daemon, project, runtime, token, ask };
};

const connectGithub = async (s: Awaited<ReturnType<typeof setup>>) => {
  const res = await h.api(s.daemon, "/api/accounts", {
    body: {
      provider: "github",
      kind: "pat",
      label: "shop repo",
      secret: GH_TOKEN,
      projectId: s.project.id,
    },
  });
  expect(res.status).toBe(201);
};

describe("git credential route (§1.11, ADR 0018)", () => {
  it("gives the project's repo token for its own remote only, from the keychain", async () => {
    const s = await setup();
    const own = { protocol: "https", host: "github.com", path: "acme/shop.git" };
    expect((await s.ask(own)).status).toBe(404); // no token connected yet
    await connectGithub(s);
    const res = await s.ask(own);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ username: "x-access-token", password: GH_TOKEN });
    expect((await s.ask({ ...own, path: "acme/other.git" })).status).toBe(403);
    expect((await s.ask({ ...own, host: "evil.example.com" })).status).toBe(403);
    expect((await s.ask(own, "x".repeat(43))).status).toBe(401);
  });

  it("refuses plain HTTP, records every issuance and limits how many an agent gets", async () => {
    const s = await setup();
    await connectGithub(s);
    const own = { protocol: "https", host: "github.com", path: "acme/shop.git" };
    expect((await s.ask({ ...own, protocol: "http" })).status).toBe(403);
    for (let i = 0; i < 30; i += 1) expect((await s.ask(own)).status).toBe(200);
    expect((await s.ask(own)).status).toBe(403); // the 31st within ten minutes
    const issued = [...s.runtime.store.since(0)].filter((e) => e.type === "credential.issued");
    expect(issued).toHaveLength(30);
    expect(JSON.stringify(issued)).not.toContain(GH_TOKEN);
  });

  it("refuses a stopped agent's token", async () => {
    const s = await setup();
    await connectGithub(s);
    s.runtime.store.append(
      { type: "agent.state", agentId: "meera" as never, status: "stopped" },
      { actor: "hq" },
    );
    expect((await s.ask({ protocol: "https", host: "github.com", path: "acme/shop" })).status).toBe(
      401,
    );
  });

  it("works through git's own credential protocol via the helper", async () => {
    const s = await setup();
    await connectGithub(s);
    const ws = mkdtempSync(join(tmpdir(), "kdsah-cred-"));
    dirs.push(ws);
    mkdirSync(join(ws, ".git"), { recursive: true });
    const tokenFile = writeTokenFile(ws, s.token);
    const out = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [gitCredentialBin(), s.daemon.url, tokenFile, "get"]);
      let stdout = "";
      child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
      child.on("close", () => {
        resolve(stdout);
      });
      child.stdin.end("protocol=https\nhost=github.com\npath=acme/shop.git\n\n");
    });
    expect(out).toBe(`username=x-access-token\npassword=${GH_TOKEN}\n`);
  });
});

describe("Lite sandbox with real git", () => {
  it("git credential fill in the clone gets the token through HQ's helper, and nothing for another repo", async () => {
    const s = await setup();
    await connectGithub(s);
    const clone = await h.repo("agent-clone");
    mkdirSync(join(clone, ".git", "kdsah-hq"), { recursive: true });
    writeTokenFile(clone, s.token);
    const lite = createLiteSandbox({
      projectId: s.project.id,
      allowlistFor: () => ({ open: false, entries: [] }),
      record: () => undefined,
      hqUrl: () => s.daemon.url,
    });
    await lite.create({ id: "meera" } as never, clone);
    const fill = (path: string) =>
      new Promise<{ code: number; stdout: string }>((resolve) => {
        const child = spawn("git", ["credential", "fill"], {
          cwd: clone,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        });
        let stdout = "";
        child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
        child.on("close", (code) => {
          resolve({ code: code ?? 1, stdout });
        });
        child.stdin.end(`protocol=https\nhost=github.com\npath=${path}\n\n`);
      });
    const own = await fill("acme/shop.git");
    expect(own.code).toBe(0);
    expect(own.stdout).toContain(`password=${GH_TOKEN}`);
    const other = await fill("acme/other.git");
    expect(other.code).not.toBe(0); // refused, and no prompt was waited for
    expect(other.stdout).not.toContain("password=");
    await lite.stop({ id: "meera" } as never);
  });

  it("reopens the recorded proxy port for a session that outlived the daemon", async () => {
    const repo = await h.repo("reattach");
    const make = () =>
      createLiteSandbox({
        projectId: "shop",
        allowlistFor: () => ({ open: false, entries: [] }),
        record: () => undefined,
        hqUrl: () => "http://127.0.0.1:7420",
        nodePath: "/usr/bin/node",
        helperPath: "/opt/hq/git-credential.js",
      });
    const before = make();
    const agent = { id: "meera" } as never;
    const handle = await before.create(agent, repo);
    const port = Number(new URL(handle.env?.HTTPS_PROXY ?? "").port);
    expect(handle.env?.GIT_TERMINAL_PROMPT).toBe("0");
    await before.stop(agent); // the daemon went away; the session kept HTTPS_PROXY
    const after = make();
    expect(await after.reattach?.(agent, repo)).toBe(true);
    // The port is in use again by the new proxy: a CONNECT is answered (refused: empty allowlist).
    const answer = await new Promise<string>((resolve) => {
      const socket = connect(port, "127.0.0.1", () => {
        socket.write("CONNECT evil.example.com:443 HTTP/1.1\r\n\r\n");
      });
      let data = "";
      socket.on("data", (c: Buffer) => (data += c.toString()));
      socket.on("close", () => {
        resolve(data);
      });
    });
    expect(answer).toContain("403");
    await after.stop(agent);
  });
});

describe("Lite sandbox", () => {
  it("gives the session its proxy, switches git to HQ's helper only, and logs blocks once a minute", async () => {
    const repo = await h.repo("lite");
    const events: HqEvent[] = [];
    let now = 0;
    const lite = createLiteSandbox({
      projectId: "shop",
      allowlistFor: () => ({ open: false, entries: [{ domain: "github.com", layer: "base" }] }),
      record: (e) => events.push(e),
      hqUrl: () => "http://127.0.0.1:7420",
      nodePath: "/usr/bin/node",
      helperPath: "/opt/hq/git-credential.js",
      now: () => now,
    });
    await runGit(["config", "--local", "credential.helper", "manager"], { cwd: repo });
    const agent = { id: "meera" } as never;
    const handle = await lite.create(agent, repo);
    const env = handle.env ?? {};
    expect(env.HTTPS_PROXY).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    expect(env.NO_PROXY).toContain("127.0.0.1");
    const helpers = (
      await runGit(["config", "--local", "--get-all", "credential.helper"], { cwd: repo })
    ).stdout.split("\n");
    expect(helpers[0]).toBe(""); // resets the user's own helpers
    expect(helpers[1]).toContain("'/opt/hq/git-credential.js' 'http://127.0.0.1:7420'");
    expect(helpers).not.toContain("manager");
    // Two blocked requests within a minute: one log entry; a minute later: another.
    const port = Number(new URL(env.HTTPS_PROXY ?? "").port);
    const refuse = async (): Promise<void> => {
      await new Promise<void>((done) => {
        const socket = connect(port, "127.0.0.1", () => {
          socket.write("CONNECT evil.example.com:443 HTTP/1.1\r\n\r\n");
        });
        socket.on("data", () => socket.end());
        socket.on("close", () => {
          done();
        });
      });
    };
    await refuse();
    await refuse();
    now += 61_000;
    await refuse();
    expect(events.filter((e) => e.type === "network.blocked")).toHaveLength(2);
    await lite.stop(agent);
    await expect(lite.setSecret("global", "X", "ref" as never)).rejects.toThrow(/Lite mode/u);
  });
});
