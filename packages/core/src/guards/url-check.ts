import { ALLOW, checkRead, deny, type GuardContext, type GuardDecision } from "./checks.js";

const LOCAL_V4 = /^127\.\d+\.\d+\.\d+$/;
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

const isLocalHost = (host: string): boolean => {
  if (host === "localhost" || LOCAL_V4.test(host) || host === "0.0.0.0") return true;
  if (host === "::1" || host === "::") return true;
  const mapped = /^::ffff:(.+)$/i.exec(host)?.[1];
  if (mapped === undefined) return false;
  return LOCAL_V4.test(mapped) || /^7f[0-9a-f]{2}:[0-9a-f]{1,4}$/i.test(mapped); // ::ffff:7f00:1
};

/** Checks a URL (or `host[:port]/path`) the call would reach. */
/**
 * Checks a URL (or `host[:port]/path`) the call would reach. `strict`: the word is a network
 * program's target, so something that looks like a URL but does not parse is refused.
 */
export const checkUrl = (
  raw: string,
  cwd: string,
  ctx: GuardContext,
  strict = false,
): GuardDecision => {
  if (raw.includes("$")) return deny("network", `HQ cannot tell which site "${raw}" reaches`);
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw);
  if (/^file:/i.test(raw)) {
    let path: string;
    try {
      path = decodeURIComponent(new URL(raw).pathname);
    } catch {
      return deny("network", "HQ could not read this file URL");
    }
    return checkRead(path, cwd, ctx, true);
  }
  let url: URL;
  try {
    url = new URL(hasScheme ? raw : `http://${raw}`);
  } catch {
    // Not a URL (a flag value, a file name) — unless it looks like one (`http://ev[i]l.com`).
    const looksLikeUrl = raw.includes("://") || /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(raw);
    return strict && looksLikeUrl
      ? deny("network", `HQ could not read the address "${raw}"`)
      : ALLOW;
  }
  if (hasScheme && !/^(https?|wss?|ftp):$/i.test(url.protocol)) {
    return deny("network", `${url.protocol} links are not allowed`);
  }
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (isLocalHost(host)) {
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    return port === ctx.daemonPort
      ? deny("hq-api", "Talk to HQ through your MCP tools, not its HTTP API")
      : ALLOW;
  }
  if (!hasScheme && !host.includes(".")) return ALLOW; // a bare word, not a host
  // Cloud metadata and link-local addresses stay closed even under the open preset (ADR 0017).
  if (host.startsWith("169.254.") || /^fe80:/iu.test(host) || host === "metadata.google.internal") {
    return deny("network", `${host} is a cloud-metadata or link-local address`);
  }
  // "*": the project chose the open preset (§1.7, ADR 0017).
  if (ctx.allowedDomains.some((d) => d === "*" || host === d || host.endsWith(`.${d}`))) {
    return ALLOW;
  }
  if (IPV4.test(host) || host.includes(":")) {
    return deny("network", `Direct IP addresses (${host}) are not on your allowlist`);
  }
  return deny(
    "network",
    `${host} is not on your allowlist; ask for it with request_access (kind "domain")`,
  );
};
