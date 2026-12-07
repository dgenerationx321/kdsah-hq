import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { writeTokenFile } from "./config.js";

/** The VM's client of HQ's git hooks (ADR 0072): what it sends, and that it refuses on any failure. */

const python3 = ["python3", "python"].find((bin) => {
  const probe = spawnSync(bin, ["-c", "import sys; print(sys.version_info[0])"], {
    encoding: "utf8",
  });
  return probe.status === 0 && probe.stdout.trim() === "3";
});

const SCRIPT = fileURLToPath(new URL("../../vm/git-hook.py", import.meta.url));
const TOKEN = "t".repeat(43);
const NO_PROXY_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/_proxy$/iu.test(name)),
);

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((done) => s.close(done));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const stub = async (respond: () => [number, string]) => {
  const seen: { path: string; auth: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      seen.push({ path: req.url ?? "", auth: req.headers.authorization ?? "", body });
      const [status, reply] = respond();
      res.writeHead(status, { "content-type": "application/json" }).end(reply);
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${String(port)}`, seen };
};

const run = (
  args: string[],
  stdin: string,
  env: Record<string, string> = {},
): Promise<{ code: number; stderr: string }> =>
  new Promise((done) => {
    const child = spawn(python3 ?? "python3", ["-I", SCRIPT, ...args], {
      env: { ...NO_PROXY_ENV, ...env },
    });
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("close", (code) => {
      done({ code: code ?? 1, stderr });
    });
    child.stdin.end(stdin);
  });

describe.skipIf(python3 === undefined)("git hook client in the VM", () => {
  const tokenFile = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "kdsah-git-hook-"));
    dirs.push(dir);
    return writeTokenFile(dir, TOKEN);
  };

  it("sends the hook, git's arguments, pre-push's stdin and git's identity, and exits as HQ says", async () => {
    const hq = await stub(() => [200, JSON.stringify({ code: 1, stderr: "KDSah-HQ: no secrets" })]);
    const result = await run(
      [hq.url, "zoya", tokenFile(), "pre-push", "origin", "https://x/y.git"],
      "refs/heads/a 1 refs/heads/a 0\n",
      { GIT_AUTHOR_NAME: "Zoya (KDSah-HQ)", GIT_DIR: "/should/not/go" },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("no secrets");
    expect(hq.seen[0]?.path).toBe("/git-hooks/zoya/pre-push");
    expect(hq.seen[0]?.auth).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(hq.seen[0]?.body ?? "{}")).toEqual({
      args: ["origin", "https://x/y.git"],
      stdin: "refs/heads/a 1 refs/heads/a 0\n",
      env: { GIT_AUTHOR_NAME: "Zoya (KDSah-HQ)" },
    });
    const ok = await stub(() => [200, JSON.stringify({ code: 0, stderr: "" })]);
    expect((await run([ok.url, "zoya", tokenFile(), "pre-commit"], "")).code).toBe(0);
  });

  it("refuses when HQ is down, refuses, answers nonsense, or its token file is damaged", async () => {
    const file = tokenFile();
    const down = await run(["http://127.0.0.1:9", "zoya", file, "pre-commit"], "");
    expect(down.code).toBe(1);
    expect(down.stderr).toContain("nothing was let through");
    const refusing = await stub(() => [403, JSON.stringify({ message: "Not this agent" })]);
    const refused = await run([refusing.url, "zoya", file, "pre-commit"], "");
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("Not this agent");
    const garbled = await stub(() => [200, "<html>"]);
    expect((await run([garbled.url, "zoya", file, "pre-commit"], "")).code).toBe(1);
    const ok = await stub(() => [200, JSON.stringify({ code: 0, stderr: "" })]);
    expect((await run([ok.url, "zoya", "/nowhere/agent.json", "pre-commit"], "")).code).toBe(1);
    expect((await run([ok.url, "zoya"], "")).code).toBe(1);
  });
});
