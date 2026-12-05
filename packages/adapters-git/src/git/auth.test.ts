import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitAuthEnv, noCredentialHelper } from "./auth.js";
import { runGit } from "./run.js";

/** HQ's own git authentication (ADR 0064): the token travels only as a header, through the environment. */

const TOKEN = "github_pat_TESTONLY_abcdef123456";
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

describe("gitAuthEnv", () => {
  it("sends the token as a Basic header, never in the arguments or the error", async () => {
    const seen: (string | undefined)[] = [];
    const server = createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    );
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${String(port)}`;
    const dir = mkdtempSync(join(tmpdir(), "hq-auth-"));
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const args = [...noCredentialHelper(origin), "ls-remote", "--", `${origin}/acme/shop.git`];
    const error = await runGit(args, {
      cwd: dir,
      env: gitAuthEnv({ origin, provider: "github", token: TOKEN, insecureForTests: true }),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const expected = `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;
    expect(seen[0]).toBe(expected);
    expect(args.join(" ")).not.toContain(TOKEN);
    expect((error as Error).message).not.toContain(TOKEN);
    expect(JSON.stringify(error)).not.toContain(expected.slice("Basic ".length));
  });

  it("uses oauth2 for GitLab and refuses anything but an http(s) origin without credentials", () => {
    const env = gitAuthEnv({
      origin: "https://gitlab.example.com:8443/x",
      provider: "gitlab",
      token: "t",
    });
    expect(env.GIT_CONFIG_KEY_0).toBe("http.https://gitlab.example.com:8443/.extraHeader");
    expect(env.GIT_CONFIG_VALUE_0).toBe(
      `Authorization: Basic ${Buffer.from("oauth2:t").toString("base64")}`,
    );
    expect(() =>
      gitAuthEnv({ origin: "http://gitlab.corp", provider: "gitlab", token: "t" }),
    ).toThrow();
    expect(() =>
      gitAuthEnv({ origin: "ssh://github.com", provider: "github", token: "t" }),
    ).toThrow();
    expect(() =>
      gitAuthEnv({ origin: "https://me:pw@github.com", provider: "github", token: "t" }),
    ).toThrow();
  });
});
