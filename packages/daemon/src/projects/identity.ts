import { basename } from "node:path";
import { randomBytes } from "node:crypto";
import type { GitProviderKind, ProjectId } from "@kdsah-hq/shared";
import { ProjectIdSchema } from "@kdsah-hq/shared";

/** A lowercase slug from a folder name: "Shop Kart!" → "shop-kart" (§1.4 id format). */
export const slugify = (name: string): string => {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/g, "");
  return slug === "" ? "project" : slug;
};

/**
 * A new project id: `<slug>-<6 hex>`, e.g. `shopkart-7f3a2c`. The random part is what makes it
 * unique; the folder name is only a readable prefix (§1.4: the id never comes from the folder).
 */
export const mintProjectId = (repoRoot: string, random = randomBytes): ProjectId =>
  mintProjectIdNamed(basename(repoRoot), random);

/** A new project id from a name rather than a folder (a clone kept in HQ's home, ADR 0064). */
export const mintProjectIdNamed = (name: string, random = randomBytes): ProjectId =>
  ProjectIdSchema.parse(`${slugify(name)}-${random(3).toString("hex")}`);

/** Removes `user:password@` from a remote URL before it is stored or shown. */
export const stripCredentials = (url: string): string =>
  url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, "$1");

const CASE_INSENSITIVE_PATHS = process.platform === "win32" || process.platform === "darwin";

const NETWORK_SCHEMES = new Set(["http:", "https:", "ssh:", "git:", "git+ssh:", "ssh+git:"]);

interface ParsedRemote {
  host: string;
  path: string;
}

const parseRemote = (url: string): ParsedRemote | undefined => {
  const scp = /^(?:[^@\s/]+@)?([^:\s/]+):(?!\/)(.+)$/.exec(url);
  if (scp?.[1] !== undefined && scp[2] !== undefined && !/^[a-z]$/i.test(scp[1])) {
    return { host: scp[1].toLowerCase(), path: scp[2] };
  }
  try {
    const parsed = new URL(url);
    // Only network remotes; "C:\repo" would otherwise parse as scheme "c:".
    if (!NETWORK_SCHEMES.has(parsed.protocol) || parsed.hostname === "") return undefined;
    return { host: parsed.hostname.toLowerCase(), path: parsed.pathname };
  } catch {
    return undefined;
  }
};

const cleanPath = (path: string): string =>
  path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");

/**
 * A comparable key for "is this the same remote?" (§1.4 second-clone prompt):
 * `git@github.com:Kumar/Shop.git`, `https://github.com/kumar/shop` and `ssh://git@github.com/kumar/shop/`
 * all map to `github.com/kumar/shop`. Local paths compare by their normalised path.
 */
export const remoteKey = (url: string): string => {
  const parsed = parseRemote(stripCredentials(url.trim()));
  if (parsed !== undefined) return `${parsed.host}/${cleanPath(parsed.path).toLowerCase()}`;
  const local = cleanPath(
    url
      .trim()
      .replace(/^file:\/\//i, "")
      .replaceAll("\\", "/"),
  );
  // Paths are case-insensitive only on Windows and (by default) macOS.
  return CASE_INSENSITIVE_PATHS ? local.toLowerCase() : local;
};

/** Which provider a remote belongs to, when the host says so; otherwise unknown (ADR 0005). */
export const detectProvider = (
  url: string,
): { kind: GitProviderKind; repo: string; baseUrl?: string } | undefined => {
  const parsed = parseRemote(stripCredentials(url.trim()));
  if (parsed === undefined) return undefined;
  const repo = cleanPath(parsed.path);
  if (!/^[^/\s]+(\/[^/\s]+)+$/.test(repo)) return undefined;
  if (parsed.host === "github.com") return { kind: "github", repo };
  if (parsed.host === "gitlab.com") return { kind: "gitlab", repo };
  // Self-hosted GitLab (§1.11): keep the server, or the provider would call gitlab.com.
  if (parsed.host.startsWith("gitlab.")) {
    return { kind: "gitlab", repo, baseUrl: `https://${parsed.host}` };
  }
  return undefined;
};
