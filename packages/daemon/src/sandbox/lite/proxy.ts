import {
  Agent as HttpAgent,
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
} from "node:http";
import { connect, isIP, type Socket } from "node:net";

export interface AgentProxy {
  /** The port on 127.0.0.1 the agent's HTTP(S)_PROXY points at. */
  port: number;
  close(): Promise<void>;
}

export interface ProxyPolicy {
  /** Whether the agent may reach this host right now (its live allowlist, §1.7). */
  allows(host: string): boolean;
  /** A refused request, for the blocked-requests log. */
  onBlocked(host: string, port: number | undefined): void;
  /** Ports CONNECT may reach (default 443 only). */
  tunnelPorts?: ReadonlySet<number>;
}

/** Concurrent connections one agent's proxy accepts (all proxies share the daemon's descriptors). */
const MAX_CONNECTIONS = 256;
const CONNECT_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 5 * 60_000;
/** HTTPS only through CONNECT: a tunnel to port 80 would carry plain HTTP with any Host header. */
const TUNNEL_PORTS = new Set([443]);
/** Headers for one hop only; never forwarded (RFC 9110 §7.6.1). */
const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.?$/u;

/** `host:port` of a CONNECT request: a DNS name or an IP literal (IPv6 in brackets), nothing else. */
export const parseAuthority = (authority: string): { host: string; port: number } | undefined => {
  const match = /^(?:\[([0-9a-f:.]+)\]|([^:[\]]+)):(\d{1,5})$/iu.exec(authority);
  const host = (match?.[1] ?? match?.[2])?.toLowerCase();
  const port = Number(match?.[3]);
  if (host === undefined || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  if (isIP(host) === 0 && !HOSTNAME.test(host)) return undefined;
  return { host, port };
};

/** Whether `host` is on the list: exact or a subdomain; `"*"` allows everything (preset open). */
export const hostAllowed = (host: string, domains: readonly string[]): boolean => {
  const h = host.toLowerCase().replace(/\.$/u, "");
  return domains.some((d) => d === "*" || (isIP(h) === 0 && (h === d || h.endsWith(`.${d}`))));
};

const refuse = (socket: Socket, status: string): void => {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

const forwardedHeaders = (headers: IncomingHttpHeaders, host: string): IncomingHttpHeaders => {
  const out: IncomingHttpHeaders = { ...headers };
  for (const name of HOP_BY_HOP) Reflect.deleteProperty(out, name);
  // The request goes to the host it was checked for: a different Host header would let a CDN route
  // it to any site behind the same edge.
  out.host = host;
  return out;
};

/**
 * One agent's Lite proxy (§1.7 enforcement, ADR 0018): an HTTP proxy on 127.0.0.1 that tunnels CONNECT
 * to port 443 (HTTPS — no TLS interception) and forwards plain-HTTP requests, only to hosts on the
 * agent's live allowlist; everything else gets 403 and is logged. One port per agent, so the log names
 * the agent without proxy credentials in the agent's environment. `port` reopens a known port (a
 * session that survived a daemon restart still points at it). Best effort by design: a program that
 * ignores proxy settings, or fronts another site behind an allowed TLS name, is not stopped.
 */
export const startAgentProxy = async (policy: ProxyPolicy, port = 0): Promise<AgentProxy> => {
  const sockets = new Set<Socket>();
  const agent = new HttpAgent({ keepAlive: true, maxSockets: 64, timeout: IDLE_TIMEOUT_MS });

  const server: Server = createServer((req: IncomingMessage, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      res.writeHead(400).end("Absolute URL required");
      return;
    }
    if (url.protocol !== "http:") {
      res.writeHead(400).end("Use CONNECT for HTTPS");
      return;
    }
    const host = url.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
    const targetPort = url.port === "" ? 80 : Number(url.port);
    const claimed = req.headers.host?.toLowerCase();
    if (claimed !== undefined && claimed !== url.host.toLowerCase()) {
      res.writeHead(400).end("The Host header must match the requested URL");
      return;
    }
    if (!policy.allows(host)) {
      policy.onBlocked(host, targetPort);
      res
        .writeHead(403, { "content-type": "text/plain" })
        .end(
          `KDSah-HQ: ${host} is not on this agent's allowlist; ask for it with request_access.\n`,
        );
      return;
    }
    const upstream = httpRequest(
      {
        host,
        port: targetPort,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: forwardedHeaders(req.headers, url.host),
        agent,
        timeout: CONNECT_TIMEOUT_MS,
      },
      (answer) => {
        const headers = { ...answer.headers };
        for (const name of HOP_BY_HOP) Reflect.deleteProperty(headers, name);
        res.writeHead(answer.statusCode ?? 502, headers);
        answer.pipe(res);
      },
    );
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  server.maxConnections = MAX_CONNECTIONS;
  server.requestTimeout = IDLE_TIMEOUT_MS;

  server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
    client.on("error", () => client.destroy());
    const target = parseAuthority(req.url ?? "");
    if (target === undefined) {
      refuse(client, "400 Bad Request");
      return;
    }
    if (!(policy.tunnelPorts ?? TUNNEL_PORTS).has(target.port) || !policy.allows(target.host)) {
      policy.onBlocked(target.host, target.port);
      refuse(client, "403 Forbidden");
      return;
    }
    let established = false;
    const upstream = connect({ port: target.port, host: target.host, timeout: CONNECT_TIMEOUT_MS });
    upstream.once("connect", () => {
      established = true;
      upstream.setTimeout(IDLE_TIMEOUT_MS);
      client.setTimeout(IDLE_TIMEOUT_MS);
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on("timeout", () => upstream.destroy());
    client.on("timeout", () => client.destroy());
    upstream.on("close", () => {
      sockets.delete(upstream);
      client.destroy();
    });
    upstream.on("error", () => {
      // Before the tunnel exists the client still speaks HTTP; after, only bytes of TLS may flow.
      if (!established && client.writable) refuse(client, "502 Bad Gateway");
      client.destroy();
    });
    client.on("close", () => upstream.destroy());
  });

  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const bound = typeof address === "object" && address !== null ? address.port : 0;

  return {
    port: bound,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        agent.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
};
