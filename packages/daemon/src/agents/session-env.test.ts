import { describe, expect, it } from "vitest";
import { validateSessionEnv } from "./session-env.js";

describe("validateSessionEnv", () => {
  it("accepts plain extra variables", () => {
    expect(() => {
      validateSessionEnv({ KDSAH_FAKE_PAUSE: "pushed", MY_FLAG: "1" });
    }).not.toThrow();
  });

  it.each([
    ["HQ_TOKEN"],
    ["hq_resume_prompt"],
    ["PATH"],
    ["Path"],
    ["NODE_OPTIONS"],
    ["LD_PRELOAD"],
    ["GITHUB_TOKEN"],
    ["OPENAI_API_KEY"],
    ["DB_PASSWORD"],
    ["MY_SECRET"],
    ["BAD-NAME"],
    [""],
  ])("refuses %s", (key) => {
    expect(() => {
      validateSessionEnv({ [key]: "x" });
    }).toThrow(expect.objectContaining({ code: "VALIDATION_FAILED" }) as Error);
  });
});
