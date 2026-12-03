import { request as httpRequest } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "../testing/harness.js";

/** The daemon serves the web UI (ADR 0046) under ADR 0024's public mode. */

let h = createHarness();
const dirs: string[] = [];
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A built UI: index.html and one hashed script. */
const fakeDist = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-ui-"));
  dirs.push(dir);
  mkdirSync(join(dir, "assets"));
  writeFileSync(
    join(dir, "index.html"),
    '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/index-AbC123.js"></script></body></html>',
  );
  writeFileSync(join(dir, "assets", "index-AbC123.js"), "console.log('hq');");
  return dir;
};

const get = (url: string, path: string) => fetch(`${url}${path}`);

/** A request with another Host header (fetch never sends one it was given). */
const statusWithHost = (port: number, path: string, host: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });

describe("the web UI", () => {
  it("serves the app without a token, with a strict CSP and no caching of the page", async () => {
    const daemon = await h.daemon(h.home(), { uiDist: fakeDist() });
    for (const path of ["/", "/__gallery", "/p/shop-7f3a2c/inbox", "/setup", "/passkeys"]) {
      const res = await get(daemon.url, path);
      expect(res.status, path).toBe(200);
      expect(await res.text()).toContain('<div id="root">');
      expect(res.headers.get("cache-control")).toBe("no-store");
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("style-src 'self'");
      expect(csp).toContain(`ws://localhost:${String(daemon.port)}`);
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("unsafe");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("gives each page a fresh style nonce, in the CSP and in a meta tag for the app", async () => {
    const daemon = await h.daemon(h.home(), { uiDist: fakeDist() });
    const nonces: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const res = await get(daemon.url, "/");
      const html = await res.text();
      const meta = /<meta name="csp-nonce" content="([^"]+)">/u.exec(html)?.[1] ?? "";
      expect(meta.length).toBeGreaterThanOrEqual(20);
      expect(res.headers.get("content-security-policy")).toContain(
        `style-src 'self' 'nonce-${meta}'`,
      );
      nonces.push(meta);
    }
    expect(nonces[0]).not.toBe(nonces[1]);
  });

  it("caches hashed assets for good and refuses anything that is not one", async () => {
    const daemon = await h.daemon(h.home(), { uiDist: fakeDist() });
    const script = await get(daemon.url, "/assets/index-AbC123.js");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toMatch(/^text\/javascript/u);
    expect(script.headers.get("cache-control")).toContain("immutable");
    expect((await get(daemon.url, "/assets/missing-1.js")).status).toBe(404);
    expect((await get(daemon.url, "/assets/index-AbC123.exe")).status).toBe(404);
    expect((await get(daemon.url, "/assets/..%2Findex.html")).status).toBe(404);
    expect((await get(daemon.url, "/assets/%2e%2e%2f%2e%2e%2fpackage.json")).status).toBe(404);
  });

  it("keeps the host check, and every other path and the API still need the token", async () => {
    const daemon = await h.daemon(h.home(), { uiDist: fakeDist() });
    expect(await statusWithHost(daemon.port, "/", "evil.example")).toBe(403);
    expect((await get(daemon.url, "/unknown-page")).status).toBe(401);
    expect((await get(daemon.url, "/api/projects")).status).toBe(401);
  });

  it("answers a plain page saying how to build it when the build is missing", async () => {
    const daemon = await h.daemon(h.home(), { uiDist: join(tmpdir(), "kdsah-no-such-ui") });
    const res = await get(daemon.url, "/");
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("pnpm build");
  });

  it("gives the local CLI the app's link with the token in the fragment", async () => {
    const daemon = await h.daemon(h.home(), { uiDist: fakeDist() });
    const { appUrl } = (await (await h.api(daemon, "/api/browser-link")).json()) as {
      appUrl: string;
    };
    expect(appUrl).toBe(`http://localhost:${String(daemon.port)}/#t=${daemon.browserToken}`);
  });
});
