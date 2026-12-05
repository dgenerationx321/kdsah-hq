import { describe, expect, it } from "vitest";
import { ConnectAccountSchema } from "./accounts.js";
import { describeZodIssues } from "./errors.js";

const issue = (input: unknown): string => {
  const result = ConnectAccountSchema.safeParse(input);
  if (result.success) throw new Error("expected a validation error");
  return describeZodIssues(result.error.issues).join("; ");
};

describe("ConnectAccountSchema", () => {
  it.each([
    { provider: "anthropic", kind: "subscription", label: "Claude Max" },
    { provider: "anthropic", kind: "api_key", label: "Claude API", secret: "sk-test-12345678" },
    { provider: "openai", kind: "oauth", label: "ChatGPT" },
    { provider: "openai", kind: "api_key", label: "OpenAI API", secret: "sk-test-12345678" },
    { provider: "github", kind: "pat", label: "shopkart repo", secret: "sk-test-12345678" },
    {
      provider: "gitlab",
      kind: "pat",
      label: "self-hosted",
      secret: "sk-test-12345678",
      baseUrl: "https://git.example.com/gitlab",
    },
    {
      provider: "telegram",
      kind: "bot_token",
      label: "HQ bot",
      secret: "123456:TEST-token_abcdefghijklmnopqrstu",
    },
  ])("accepts $provider $kind", (body) => {
    expect(ConnectAccountSchema.parse(body)).toEqual(body);
  });

  it("refuses a Telegram secret that is not shaped like a bot token (ADR 0063)", () => {
    expect(
      issue({ provider: "telegram", kind: "bot_token", label: "x", secret: "sk-test-12345678" }),
    ).toMatch(/token BotFather gave you/);
  });

  it("refuses a kind the provider does not support", () => {
    expect(
      issue({ provider: "github", kind: "api_key", label: "x", secret: "sk-test-12345678" }),
    ).toMatch(/kind must be one of pat for github/);
  });

  it("refuses a secret for a login the CLI keeps itself", () => {
    expect(
      issue({
        provider: "anthropic",
        kind: "subscription",
        label: "x",
        secret: "sk-test-12345678",
      }),
    ).toMatch(/secret must be absent for subscription/);
  });

  it("requires a secret for keys and tokens", () => {
    expect(issue({ provider: "openai", kind: "api_key", label: "x" })).toMatch(
      /secret is required for api_key/,
    );
  });

  it("allows a base URL only for GitLab, and only over https", () => {
    expect(
      issue({
        provider: "github",
        kind: "pat",
        label: "x",
        secret: "sk-test-12345678",
        baseUrl: "https://a.b",
      }),
    ).toMatch(/baseUrl is only for self-hosted GitLab/);
    expect(
      issue({
        provider: "gitlab",
        kind: "pat",
        label: "x",
        secret: "sk-test-12345678",
        baseUrl: "http://a.b",
      }),
    ).toMatch(/baseUrl must be an https:\/\/ URL/);
  });

  it("refuses credentials, queries and fragments in a base URL", () => {
    for (const baseUrl of [
      "https://user:glpat-xxx@git.example.com",
      "https://git.example.com/?private_token=x",
      "https://git.example.com/#x",
    ]) {
      expect(
        issue({ provider: "gitlab", kind: "pat", label: "x", secret: "sk-test-12345678", baseUrl }),
      ).toMatch(/baseUrl must not contain a user name, password, query or fragment/);
    }
  });

  it("refuses a blank secret in plain words", () => {
    expect(issue({ provider: "github", kind: "pat", label: "x", secret: "   " })).toMatch(
      /secret must not be blank/,
    );
  });

  it("refuses unknown fields", () => {
    expect(issue({ provider: "openai", kind: "oauth", label: "x", token: "t" })).toMatch(/token/);
  });
});

describe("secret length (review of PR #21)", () => {
  it("needs 8 to 1024 characters, so redaction and every OS keychain can handle it", () => {
    const base = { provider: "github", kind: "pat", label: "x" };
    expect(issue({ ...base, secret: "short" })).toMatch(/secret must be at least 8 characters/);
    expect(issue({ ...base, secret: "a".repeat(1025) })).toMatch(/secret must be at most 1024/);
  });
});
