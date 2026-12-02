import type { AgentId, GrantRow, NetworkYaml, RoleId } from "@kdsah-hq/shared";

/** Where an allowlist entry came from (§1.7 layers). */
export type AllowLayer = "base" | "stack" | "role" | "project" | "grant";

export interface AllowEntry {
  domain: string;
  layer: AllowLayer;
  /** For a grant: when it ends (one-hour grants); absent for lasting ones. */
  expiresAt?: string;
}

export interface Allowlist {
  /** Every domain is allowed (preset `open`); `entries` still lists the layers for the UI. */
  open: boolean;
  entries: AllowEntry[];
}

export interface AllowlistInput {
  agentId: AgentId;
  role: RoleId;
  base: readonly string[];
  /** Docs and APIs of detected tools (stack registry, Phase 2). */
  stackDomains?: readonly string[];
  /** The role file's extra domains (§1.10, Phase 2). */
  roleDomains?: readonly string[];
  network: NetworkYaml;
  grants: Readonly<Record<string, GrantRow>>;
  /** ISO time: grants that ended are not counted even before the sweeper revokes them. */
  now: string;
}

/** Whether a grant has ended by `nowMs` (times compared as times, not as strings). */
const ended = (grant: GrantRow, nowMs: number): boolean =>
  grant.expiresAt !== undefined && Date.parse(grant.expiresAt) <= nowMs;

/**
 * Which layers each preset uses (§1.7 `preset`, ADR 0017):
 * - strict: the base layer, the project's own list (`network.yaml`) and the user's grants;
 * - balanced (default): plus the stack and role layers;
 * - open: every domain is allowed (and shown with a warning).
 */
const PRESET_LAYERS: Readonly<Record<NetworkYaml["preset"], ReadonlySet<AllowLayer>>> = {
  strict: new Set(["base", "project", "grant"]),
  balanced: new Set(["base", "stack", "role", "project", "grant"]),
  open: new Set(["base", "stack", "role", "project", "grant"]),
};

/**
 * One agent's effective allowlist (§1.7): base, stack, role, project (`network.yaml`: the project list,
 * the agent's role and the agent itself) and active grants for the agent or the whole project, each
 * entry with the layer it came from. A domain listed by several layers keeps the most specific one
 * (grant > project > role > stack > base). Pure: `now` decides which grants still count.
 */
export const effectiveAllowlist = (input: AllowlistInput): Allowlist => {
  const layers = PRESET_LAYERS[input.network.preset];
  const nowMs = Date.parse(input.now);
  const byDomain = new Map<string, AllowEntry>();
  const add = (domains: readonly string[] | undefined, layer: AllowLayer, expiresAt?: string) => {
    if (!layers.has(layer)) return;
    for (const raw of domains ?? []) {
      const domain = raw.toLowerCase();
      byDomain.set(domain, { domain, layer, ...(expiresAt === undefined ? {} : { expiresAt }) });
    }
  };
  add(input.base, "base");
  add(input.stackDomains, "stack");
  add(input.roleDomains, "role");
  add(
    [
      ...input.network.project,
      ...(input.network.roles[input.role] ?? []),
      ...(input.network.agents[input.agentId] ?? []),
    ],
    "project",
  );
  for (const grant of Object.values(input.grants)) {
    if (grant.kind !== "domain" || grant.status !== "active") continue;
    if (ended(grant, nowMs)) continue;
    if (grant.agentId !== undefined && grant.agentId !== input.agentId) continue;
    // A lasting entry for the same domain wins over an expiring one, so the list never shows an expiry
    // for a domain that stays allowed.
    const existing = byDomain.get(grant.value);
    if (
      grant.expiresAt !== undefined &&
      existing?.layer === "grant" &&
      existing.expiresAt === undefined
    ) {
      continue;
    }
    add([grant.value], "grant", grant.expiresAt);
  }
  return {
    open: input.network.preset === "open",
    entries: [...byDomain.values()].sort((a, b) => a.domain.localeCompare(b.domain)),
  };
};

/** The domains a guard or proxy checks against (a domain also covers its subdomains). */
export const allowedDomains = (list: Allowlist): string[] =>
  list.open ? ["*"] : list.entries.map((e) => e.domain);

/** Grants that ended by `now` and are still active: the expiry sweeper revokes them. */
export const expiredGrants = (
  grants: Readonly<Record<string, GrantRow>>,
  now: string,
): GrantRow[] =>
  Object.values(grants).filter((g) => g.status === "active" && ended(g, Date.parse(now)));

/**
 * Domains that let data out easily (§1.7 "paste sites, file-sharing, generic webhooks"): the Inbox and
 * Settings show a warning before such a domain is allowed.
 */
const EXFIL_DOMAINS = [
  "pastebin.com",
  "paste.ee",
  "hastebin.com",
  "ghostbin.co",
  "dpaste.org",
  "rentry.co",
  "gist.githubusercontent.com",
  "transfer.sh",
  "file.io",
  "0x0.st",
  "wetransfer.com",
  "mega.nz",
  "dropbox.com",
  "anonfiles.com",
  "gofile.io",
  "webhook.site",
  "requestbin.com",
  "pipedream.net",
  "beeceptor.com",
  "ngrok.io",
  "ngrok-free.app",
  "ngrok.app",
  "trycloudflare.com",
  "hooks.slack.com",
  "discord.com",
  "discordapp.com",
  "api.telegram.org",
] as const;

export const isExfilRisk = (domain: string): boolean => {
  const host = domain.toLowerCase();
  return EXFIL_DOMAINS.some((risky) => host === risky || host.endsWith(`.${risky}`));
};
