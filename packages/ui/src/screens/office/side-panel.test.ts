import { describe, expect, it } from "vitest";
import type { MessageRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";
import { leadLastWords } from "./SidePanel.js";

const msg = (id: string, fromId: string, at: string, body: string) =>
  ({ id, threadId: "t", fromId, toId: "user", kind: "info", body, at }) as MessageRow;
const stateWith = (messages: MessageRow[]) =>
  ({ messages: Object.fromEntries(messages.map((m) => [m.id, m])) }) as unknown as ProjectState;

describe("the lead's card (R5)", () => {
  it("shows the lead's latest message, on one line, cut to a card's length", () => {
    const s = stateWith([
      msg("1", "asha", "2026-12-08T10:00:00.000Z", "First plan."),
      msg("2", "asha", "2026-12-08T11:00:00.000Z", "Spec   sent\nfor approval."),
      msg("3", "meera", "2026-12-08T12:00:00.000Z", "Not the lead."),
    ]);
    expect(leadLastWords(s, "asha")).toBe("Spec sent for approval.");
    const long = stateWith([msg("1", "asha", "2026-12-08T10:00:00.000Z", "x".repeat(400))]);
    expect(leadLastWords(long, "asha")).toHaveLength(158);
    expect(leadLastWords(stateWith([]), "asha")).toBeUndefined();
    // Sent as "lead" (the role's address) counts too.
    const byRole = stateWith([msg("1", "lead", "2026-12-08T10:00:00.000Z", "Team proposed.")]);
    expect(leadLastWords(byRole, "asha")).toBe("Team proposed.");
  });
});
