import { HqError, WAKE_NUDGE } from "@kdsah-hq/shared";

/**
 * Full messages are never typed into a terminal (§1.6): the only text a session host ever writes is
 * the fixed wake nudge. Anything else is refused here, in every host, not only by its callers.
 */
export const assertWakeNudge = (agentId: string, text: string): void => {
  if (text !== WAKE_NUDGE) {
    throw new HqError(
      "VALIDATION_FAILED",
      `Only the wake nudge may be typed into ${agentId}'s terminal`,
      { fix: "Queue the text as a message; the agent reads it with check_inbox." },
    );
  }
};
