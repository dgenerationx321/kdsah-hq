import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  baseAllowlist,
  effectiveAllowlist,
  expiredGrants,
  isExfilRisk,
  type Allowlist,
} from "@kdsah-hq/core";
import {
  NETWORK_YAML_PATH,
  NetworkYamlSchema,
  parseNetworkYaml,
  type Clock,
  type AllowlistView,
  type Logger,
  type NetworkYaml,
} from "@kdsah-hq/shared";
import type { ProjectRegistry } from "../projects/registry.js";

/** No file: the default (balanced, nothing extra). */
const DEFAULT_NETWORK = NetworkYamlSchema.parse({});
/** A damaged file: the narrowest list, never a wider one (fail closed). */
const DAMAGED_NETWORK = NetworkYamlSchema.parse({ preset: "strict" });

export interface NetworkService {
  /** The project's `.kdsah-hq/network.yaml`, re-read when it changes on disk. */
  networkYaml(projectId: string): NetworkYaml;
  /** One agent's effective allowlist right now (§1.7), with each entry's layer. */
  allowlistFor(projectId: string, agentId: string): Allowlist;
  /** Every agent's allowlist for the snapshot, with data-exfil warnings (§1.7). */
  allowlistsOf(projectId: string): Record<string, AllowlistView>;
  /** Revokes every grant that has ended (§1.7 "expired grants are removed automatically"). */
  sweepExpired(): number;
}

/**
 * Network access per agent (§1.7, ADR 0017): `network.yaml` from the user's checkout, the base layer
 * from the agent's CLI and the git host, and the project's grants. The PreToolUse guard reads it on
 * every web call; the sandboxes (P1-11, P1-12) apply it on every grant and expiry.
 */
export const createNetworkService = (deps: {
  registry: ProjectRegistry;
  clock: Clock;
  logger?: Logger;
}): NetworkService => {
  const { registry, clock, logger } = deps;
  const cache = new Map<string, { mtimeMs: number; size: number; value: NetworkYaml }>();

  const networkYaml = (projectId: string): NetworkYaml => {
    const path = join(registry.get(projectId).repoRoot, NETWORK_YAML_PATH);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      cache.delete(projectId);
      return DEFAULT_NETWORK;
    }
    const hit = cache.get(projectId);
    if (hit?.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.value;
    let value: NetworkYaml;
    try {
      value = parseNetworkYaml(readFileSync(path, "utf8"));
    } catch (error) {
      logger?.warn(
        { err: error, projectId },
        `${NETWORK_YAML_PATH} is not valid; agents get the strict preset until it is fixed`,
      );
      value = DAMAGED_NETWORK;
    }
    cache.set(projectId, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    return value;
  };

  return {
    networkYaml,

    allowlistFor(projectId, agentId) {
      const runtime = registry.runtime(projectId);
      const agent = runtime.engine.state("agents")[agentId];
      if (agent === undefined) return { open: false, entries: [] };
      return effectiveAllowlist({
        agentId: agent.id,
        role: agent.role,
        base: baseAllowlist(agent.cli, registry.get(projectId).remoteUrl),
        network: networkYaml(projectId),
        grants: runtime.engine.state("grants"),
        now: clock.now().toISOString(),
      });
    },

    allowlistsOf(projectId) {
      const agents = registry.runtime(projectId).engine.state("agents");
      const views: Record<string, AllowlistView> = {};
      for (const agentId of Object.keys(agents)) {
        const list = this.allowlistFor(projectId, agentId);
        views[agentId] = {
          open: list.open,
          entries: list.entries.map((e) => ({ ...e, exfilRisk: isExfilRisk(e.domain) })),
        };
      }
      return views;
    },

    sweepExpired() {
      const now = clock.now().toISOString();
      let revoked = 0;
      for (const project of registry.list()) {
        try {
          const runtime = registry.runtime(project.id);
          const ended = expiredGrants(runtime.engine.state("grants"), now);
          if (ended.length === 0) continue;
          runtime.store.appendMany(
            ended.map((g) => ({
              type: "access.revoked" as const,
              grantId: g.id,
              reason: "expired" as const,
            })),
            { actor: "hq" },
          );
          revoked += ended.length;
        } catch (error) {
          logger?.warn({ err: error, projectId: project.id }, "could not revoke expired grants");
        }
      }
      return revoked;
    },
  };
};
