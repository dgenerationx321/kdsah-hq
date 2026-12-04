import { describe, expect, it } from "vitest";
import { ConnectAccountSchema } from "@kdsah-hq/shared";
import { connectBody } from "./ConnectAccount.js";

/** The connect form sends exactly what `POST /api/accounts` accepts (ADR 0010). */
describe("connectBody", () => {
  const base = { label: " Work Claude ", secret: "sk-ant-0123456789", baseUrl: "" };

  it("sends no secret for a CLI login, and the schema accepts it", () => {
    const body = connectBody({ ...base, provider: "anthropic", kind: "subscription" });
    expect(body).toEqual({ provider: "anthropic", kind: "subscription", label: "Work Claude" });
    expect(ConnectAccountSchema.safeParse(body).success).toBe(true);
  });

  it("sends the key for an API key, the base URL only for GitLab, the project only for git tokens", () => {
    expect(
      connectBody({ ...base, provider: "openai", kind: "api_key", projectId: "shop" }),
    ).toEqual({
      provider: "openai",
      kind: "api_key",
      label: "Work Claude",
      secret: "sk-ant-0123456789",
    });
    const gitlab = connectBody({
      ...base,
      provider: "gitlab",
      kind: "pat",
      baseUrl: " https://gitlab.example.com ",
      projectId: "shop-7f3a2c",
    });
    expect(gitlab).toMatchObject({
      baseUrl: "https://gitlab.example.com",
      projectId: "shop-7f3a2c",
    });
    expect(ConnectAccountSchema.safeParse(gitlab).success).toBe(true);
  });
});
