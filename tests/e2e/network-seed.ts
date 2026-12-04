import type { HqEvent } from "@kdsah-hq/shared";

/** Settings → Network (P3-09 part C): an agent, a grant, a request, and requests its proxy refused. */

const HASH = "c".repeat(64);

export const NETWORK_EVENTS: HqEvent[] = [
  {
    type: "agent.hired",
    agentId: "kabir",
    name: "Kabir",
    role: "backend-dev",
    cli: "claude-code",
    modelTier: "medium",
    sandboxMode: "lite",
    tokenHash: HASH,
  } as unknown as HqEvent,
  { type: "agent.state", agentId: "kabir", status: "idle" } as unknown as HqEvent,
  {
    type: "access.granted",
    grantId: "grant_e2e001",
    kind: "domain",
    value: "docs.stripe.com",
    scope: "agent",
    agentId: "kabir",
  } as unknown as HqEvent,
  { type: "network.blocked", agentId: "kabir", host: "10.0.0.8", port: 5432, via: "proxy" },
  { type: "network.blocked", agentId: "kabir", host: "pastebin.com", port: 443, via: "proxy" },
  {
    type: "network.blocked",
    agentId: "kabir",
    host: "uploads.example.net",
    port: 443,
    via: "proxy",
  },
] as HqEvent[];
