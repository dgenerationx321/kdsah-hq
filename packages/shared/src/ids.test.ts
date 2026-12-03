import { describe, expect, it } from "vitest";
import { ActorSchema, AgentIdSchema, ProjectIdSchema, RelPathSchema, TaskIdSchema } from "./ids.js";

describe("ids", () => {
  it.each(["shopkart-7f3a2c", "my-app-000aff"])("accepts project id %s", (id) => {
    expect(ProjectIdSchema.safeParse(id).success).toBe(true);
  });

  it.each(["shopkart", "ShopKart-7f3a2c", "shopkart-7f3a2", "shopkart-7F3A2C"])(
    "rejects project id %s",
    (id) => {
      expect(ProjectIdSchema.safeParse(id).success).toBe(false);
    },
  );

  it.each(["user", "hq", "lead", "all", "constructor"])("rejects reserved agent id %s", (id) => {
    expect(AgentIdSchema.safeParse(id).success).toBe(false);
  });

  it.each(["meera", "ravi-2"])("accepts agent id %s", (id) => {
    expect(AgentIdSchema.safeParse(id).success).toBe(true);
  });

  it.each(["Meera", "2ravi", "a", "x".repeat(33)])("rejects agent id %s", (id) => {
    expect(AgentIdSchema.safeParse(id).success).toBe(false);
  });

  it("accepts the spec task id format only", () => {
    expect(TaskIdSchema.safeParse("M2-T07").success).toBe(true);
    expect(TaskIdSchema.safeParse("M2T07").success).toBe(false);
  });

  it("accepts user, hq and agents as actors", () => {
    expect(ActorSchema.safeParse("user").success).toBe(true);
    expect(ActorSchema.safeParse("hq").success).toBe(true);
    expect(ActorSchema.safeParse("meera").success).toBe(true);
    expect(ActorSchema.safeParse("lead").success).toBe(false);
  });
});

describe("RelPath", () => {
  it.each(["src/app/page.tsx", "src/**/*.ts", "package.json"])("accepts %s", (p) => {
    expect(RelPathSchema.safeParse(p).success).toBe(true);
  });

  it.each([
    ["/etc/passwd", "relative"],
    ["../outside", ".."],
    ["src/../../x", ".."],
    ["src\\app.ts", "separator"],
    ["C:/Windows", "drive letter"],
    ["", "empty"],
  ])("rejects %s (%s)", (p) => {
    expect(RelPathSchema.safeParse(p).success).toBe(false);
  });
});
