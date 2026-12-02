import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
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
}

/** `host:port` of a CONNECT request; IPv6 in brackets. */
export const parseAuthority = (authority: string): { host: string; port: number } | undefined => {
  const match = /^(?:\[([0-9a-f:.]+)\]|([^:[\]]+)):(\d{1,5})$/iu.exec(authority);
  const host = (match?.[1] ?? match?.[2])?.toLowerCase();
  const port = Number(match?.[3]);
  if (host === undefined || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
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

/**
 * One agent's Lite proxy (§1.7 enforcement, ADR 0018): an HTTP proxy on 127.0.0.1 that tunnels CONNECT
 * (HTTPS — no TLS interception) and forwards plain-HTTP requests, only to hosts on the agent's live
 * allowlist; everything else gets 403 and is logged. One port per agent, so the log names the agent
 * without proxy credentials in the agent's environment. Best effort by design: a program that ignores
 * proxy settings is not stopped (the UI says so for Lite mode).
 */
export const startAgentProxy = async (policy: ProxyPolicy): Promise<AgentProxy> => {
  const sockets = new Set<Socket>();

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
    const port = url.port === "" ? 80 : Number(url.port);
    if (!policy.allows(host)) {
      policy.onBlocked(host, port);
      res
        .writeHead(403, { "content-type": "text/plain" })
        .end(
          `KDSah-HQ: ${host} is not on this agent's allowlist; ask for it with request_access.\n`,
        );
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    const upstream = httpRequest(
      { host, port, method: req.method, path: `${url.pathname}${url.search}`, headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
    req.pipe(upstream);
  });

  server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
    client.on("error", () => client.destroy());
    const target = parseAuthority(req.url ?? "");
    if (target === undefined) {
      refuse(client, "400 Bad Request");
      return;
    }
    if (!policy.allows(target.host)) {
      policy.onBlocked(target.host, target.port);
      refuse(client, "403 Forbidden");
      return;
    }
    const upstream = connect(target.port, target.host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on("close", () => sockets.delete(upstream));
    upstream.on("error", () => {
      if (client.writable) refuse(client, "502 Bad Gateway");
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
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
};
