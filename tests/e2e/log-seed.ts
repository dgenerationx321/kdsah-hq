import type { HqEvent } from "@kdsah-hq/shared";

/** A long, valid log (P3-08 part B): one agent hired, then its usage turn after turn. */
export const longLog = (count: number): HqEvent[] => {
  const events: HqEvent[] = [
    {
      type: "agent.hired",
      agentId: "meera",
      name: "Meera",
      role: "frontend-dev",
      cli: "claude-code",
      modelTier: "medium",
      sandboxMode: "lite",
      tokenHash: "a".repeat(64),
    } as unknown as HqEvent,
  ];
  for (let i = 1; i < count; i += 1) {
    events.push({
      type: "usage.recorded",
      agentId: "meera",
      mode: "subscription",
      usage: {
        model: "fake-small",
        inputTokens: 1000 + i,
        outputTokens: 100,
        cacheRead: 0,
        cacheWrite: 0,
      },
    } as unknown as HqEvent);
  }
  return events;
};
