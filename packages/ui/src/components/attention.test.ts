import { describe, expect, it } from "vitest";
import type { ActionRow } from "@kdsah-hq/shared";
import { attentionOn, openItemIds } from "./attention.js";

const item = (id: string, status: string) => ({ id, status }) as unknown as ActionRow;

describe("Needs you attention (ADR 0074)", () => {
  it("lists only open items, in a stable order", () => {
    expect(openItemIds(undefined)).toBe("");
    expect(
      openItemIds({ b: item("b", "open"), a: item("a", "open"), c: item("c", "resolved") }),
    ).toBe("a b");
  });

  it("pulses while an open item was not seen in the Inbox", () => {
    expect(attentionOn(undefined, "a b")).toBe(true);
    expect(attentionOn(new Set(["a"]), "a b")).toBe(true);
  });

  it("is still once the Inbox showed every open item, or nothing waits", () => {
    expect(attentionOn(new Set(["a", "b"]), "a b")).toBe(false);
    expect(attentionOn(new Set(["a", "b"]), "b")).toBe(false);
    expect(attentionOn(undefined, "")).toBe(false);
  });
});
