import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { WsClientMessageSchema, RegisterProjectBodySchema } from "./api.js";

describe("shared package boundaries", () => {
  it("depends only on zod and yaml at runtime", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual(["yaml", "zod"]);
  });
});

describe("API schemas (§2.3)", () => {
  it.each([
    "/home/kumar/shopkart",
    "C:\\code\\shopkart",
    "D:/code/shopkart",
    "\\\\server\\share\\repo",
  ])("accepts absolute path %s", (path) => {
    expect(RegisterProjectBodySchema.safeParse({ path }).success).toBe(true);
  });

  it.each(["shopkart", "./shopkart", "~/shopkart"])("rejects relative path %s", (path) => {
    expect(RegisterProjectBodySchema.safeParse({ path }).success).toBe(false);
  });

  it("validates WebSocket client messages", () => {
    expect(WsClientMessageSchema.safeParse({ t: "resume-from", eventId: 42 }).success).toBe(true);
    expect(WsClientMessageSchema.safeParse({ t: "sub-term", agentId: "meera" }).success).toBe(true);
    expect(WsClientMessageSchema.safeParse({ t: "sub-term", agentId: "user" }).success).toBe(false);
    expect(WsClientMessageSchema.safeParse({ t: "exec", cmd: "rm -rf /" }).success).toBe(false);
  });
});
