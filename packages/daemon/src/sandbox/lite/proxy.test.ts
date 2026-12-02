import { createServer, request, type Server } from "node:http";
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { hostAllowed, parseAuthority, startAgentProxy, type AgentProxy } from "./proxy.js";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A plain HTTP server standing in for a website; it echoes the path and the Host it was given. */
const site = async (): Promise<number> => {
  const server: Server = createServer((req, res) => {
    res.end(`hello from ${req.url ?? ""} as ${req.headers.host ?? ""}`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(
    () =>
      new Promise((done) => {
        server.close(() => {
          done();
        });
      }),
  );
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};

const proxyFor = async (allowed: string[], tunnelPorts?: number[], port?: number) => {
  const blocked: string[] = [];
  const proxy: AgentProxy = await startAgentProxy(
    {
      allows: (host) => allowed.includes(host),
      onBlocked: (host, p) => blocked.push(`${host}:${String(p)}`),
      ...(tunnelPorts === undefined ? {} : { tunnelPorts: new Set(tunnelPorts) }),
    },
    port,
  );
  closers.push(() => proxy.close());
  return { proxy, blocked };
};

const viaProxy = (
  proxyPort: number,
  url: string,
  host = new URL(url).host,
): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: proxyPort, method: "GET", path: url, headers: { host } },
      (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString()));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });

const tunnel = (proxyPort: number, target: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = connect(proxyPort, "127.0.0.1", () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    let data = "";
    let sent = false;
    socket.on("data", (chunk: Buffer) => {
      data += chunk.toString();
      if (!sent && data.startsWith("HTTP/1.1 200")) {
        sent = true;
        socket.write(`GET /through HTTP/1.1\r\nHost: ${target}\r\nConnection: close\r\n\r\n`);
      }
    });
    socket.on("end", () => {
      resolve(data);
    });
    socket.on("error", reject);
  });

describe("Lite proxy (§1.7, ADR 0018)", () => {
  it("forwards plain HTTP to an allowed host and refuses the rest, logging it", async () => {
    const port = await site();
    const { proxy, blocked } = await proxyFor(["localhost"]);
    const ok = await viaProxy(proxy.port, `http://localhost:${String(port)}/page`);
    expect(ok).toEqual({
      status: 200,
      body: `hello from /page as localhost:${String(port)}`,
    });
    const refused = await viaProxy(proxy.port, "http://pastebin.com/raw/x");
    expect(refused.status).toBe(403);
    expect(refused.body).toContain("request_access");
    expect(blocked).toEqual(["pastebin.com:80"]);
  });

  it("refuses a Host header that differs from the URL (no routing to another site on the same edge)", async () => {
    const port = await site();
    const { proxy } = await proxyFor(["localhost"]);
    const tricked = await viaProxy(
      proxy.port,
      `http://localhost:${String(port)}/page`,
      "attacker.example",
    );
    expect(tricked.status).toBe(400);
  });

  it("tunnels CONNECT only to allowed hosts on allowed ports (443 by default)", async () => {
    const port = await site();
    const { proxy, blocked } = await proxyFor(["localhost"], [port]);
    const answer = await tunnel(proxy.port, `localhost:${String(port)}`);
    expect(answer).toContain("200 Connection Established");
    expect(answer).toContain("hello from /through");
    expect(await tunnel(proxy.port, "evil.example.com:443")).toContain("403 Forbidden");
    // Default ports: a tunnel to port 80 would carry plain HTTP with any Host header.
    const strict = await proxyFor(["localhost"]);
    expect(await tunnel(strict.proxy.port, `localhost:${String(port)}`)).toContain("403 Forbidden");
    expect(blocked).toEqual(["evil.example.com:443"]);
  });

  it("frees its port on close and can reopen a given port", async () => {
    const { proxy } = await proxyFor([]);
    const port = proxy.port;
    await proxy.close();
    closers.length = 0;
    const again = await proxyFor([], undefined, port);
    expect(again.proxy.port).toBe(port);
  });
});

describe("host rules", () => {
  it("matches exact hosts and subdomains, never bare IPs unless everything is open", () => {
    expect(hostAllowed("api.github.com", ["github.com"])).toBe(true);
    expect(hostAllowed("github.com.", ["github.com"])).toBe(true);
    expect(hostAllowed("notgithub.com", ["github.com"])).toBe(false);
    expect(hostAllowed("140.82.112.3", ["github.com"])).toBe(false);
    expect(hostAllowed("140.82.112.3", ["*"])).toBe(true);
  });

  it("reads CONNECT authorities: DNS names and IP literals only", () => {
    expect(parseAuthority("github.com:443")).toEqual({ host: "github.com", port: 443 });
    expect(parseAuthority("[::1]:8080")).toEqual({ host: "::1", port: 8080 });
    expect(parseAuthority("github.com")).toBeUndefined();
    expect(parseAuthority("github.com:99999")).toBeUndefined();
    expect(parseAuthority("evil.com#.github.com:443")).toBeUndefined();
  });
});
