import { parseEvent, type HqEventType, type StoredEvent } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";

let nextId = 1;

/** A stored event built from the shared fixture for `type`, with overrides. Test-only. */
export const stored = (
  type: HqEventType,
  overrides: Record<string, unknown> = {},
  at = "2026-11-30T12:00:00.000Z",
): StoredEvent => {
  const event = parseEvent({ ...EVENT_FIXTURES[type], ...overrides });
  const id = nextId;
  nextId += 1;
  return { ...event, id, at, actor: "hq" };
};
