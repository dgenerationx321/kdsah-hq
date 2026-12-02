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
