import { describe, expect, it } from "vitest";
import { z } from "zod";
import { describeZodIssues, HqError, hqErrorFromZod, isHqError } from "./errors.js";

describe("HqError", () => {
  it("carries code, plain message and fix", () => {
    const error = new HqError("PORT_IN_USE", "Port 7420 is busy", { fix: "--port 8420" });
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("PORT_IN_USE");
    expect(error.message).toBe("Port 7420 is busy");
    expect(error.fix).toBe("--port 8420");
    expect(error.name).toBe("HqError");
  });

  it("is recognised by isHqError and nothing else is", () => {
    expect(isHqError(new HqError("INTERNAL", "x"))).toBe(true);
    expect(isHqError(new Error("x"))).toBe(false);
    expect(isHqError({ code: "INTERNAL" })).toBe(false);
  });

  it("keeps the cause for logs", () => {
    const cause = new Error("root");
    expect(new HqError("INTERNAL", "x", { cause }).cause).toBe(cause);
  });
});

describe("describeZodIssues", () => {
  const Schema = z.strictObject({
    tasks: z.array(z.strictObject({ size: z.enum(["S", "M", "L"]), title: z.string() })),
  });

  const sentences = (input: unknown): string[] => {
    const result = Schema.safeParse(input);
    if (result.success) throw new Error("expected failure");
    return describeZodIssues(result.error.issues);
  };

  it("names nested paths and allowed values", () => {
    expect(sentences({ tasks: [{ size: "XL", title: "a" }] })).toEqual([
      "tasks[0].size must be one of S, M, L",
    ]);
  });

  it("names unknown fields", () => {
    expect(sentences({ tasks: [], extra: 1 })).toEqual(["value has unknown field extra"]);
  });

  it("explains a missing field by its expected type", () => {
    expect(sentences({ tasks: [{ size: "S" }] })).toEqual(["tasks[0].title must be string"]);
  });

  it("builds an HqError with every sentence", () => {
    const result = Schema.safeParse({ tasks: [{ size: "XL" }] });
    if (result.success) throw new Error("expected failure");
    const error = hqErrorFromZod("VALIDATION_FAILED", "Task list is not valid", result.error);
    expect(error.code).toBe("VALIDATION_FAILED");
    expect(error.message).toBe(
      "Task list is not valid: tasks[0].size must be one of S, M, L; tasks[0].title must be string",
    );
  });
});
