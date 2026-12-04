import { describe, expect, it } from "vitest";
import { ApiError } from "../data/api.js";
import { en, type MessageKey } from "../i18n/en.js";
import { hi } from "../i18n/hi.js";
import { errorText } from "./errors.js";

const tEn = (key: MessageKey): string => en[key];
const tHi = (key: MessageKey): string => hi[key];

describe("errorText", () => {
  it("explains a known daemon code in the user's language and keeps HQ's own words as detail", () => {
    const error = new ApiError(409, "CONFLICT", "Inbox item act_1 is already resolved", "Reload.");
    expect(errorText(tEn, error)).toEqual({
      lead: en["err.CONFLICT"],
      detail: "Inbox item act_1 is already resolved Reload.",
    });
    expect(errorText(tHi, error).lead).toBe(hi["err.CONFLICT"]);
  });

  it("falls back for unknown codes, network failures and plain errors", () => {
    expect(errorText(tEn, new ApiError(500, "WEIRD", "x")).lead).toBe(en["err.other"]);
    expect(errorText(tEn, new TypeError("Failed to fetch"))).toEqual({ lead: en["err.network"] });
    expect(errorText(tEn, new Error("boom"))).toEqual({ lead: en["err.other"], detail: "boom" });
  });
});
