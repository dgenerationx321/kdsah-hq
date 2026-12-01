import { describe, expect, it } from "vitest";
import { validateSessionEnv } from "./session-env.js";

describe("validateSessionEnv", () => {
  it("accepts plain extra variables", () => {
    expect(() => {
      validateSessionEnv({
        KDSAH_FAKE_PAUSE: "pushed",
        MY_FLAG: "1",
        GIT_AUTHOR_NAME: "Meera",
        GIT_AUTHOR_EMAIL: "meera@example.invalid",
        PATCH_LEVEL: "2",
      });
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
    ["AWS_ACCESS_KEY_ID"],
    ["GITHUB_PAT"],
    ["OAUTH_CLIENT"],
    ["AUTH"],
    ["DATABASE_URL"],
    ["AWS_SESSION_TOKEN"],
    ["BAD-NAME"],
    [""],
  ])("refuses %s", (key) => {
    expect(() => {
      validateSessionEnv({ [key]: "x" });
    }).toThrow(expect.objectContaining({ code: "VALIDATION_FAILED" }) as Error);
  });
});
