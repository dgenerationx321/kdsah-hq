import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { HqError } from "@kdsah-hq/shared";
import { registerErrorHandling, statusFor } from "./errors.js";

const app = () => {
  const instance = Fastify({ logger: false });
  registerErrorHandling(instance);
  instance.get("/hq", () => {
    throw new HqError("CONFLICT", "Project already exists", { fix: "Open it instead" });
  });
  instance.get("/boom", () => {
    throw new Error("secret internal detail at /home/user/.kdsah-hq");
  });
  instance.post("/json", (request) => request.body ?? null);
  return instance;
};

describe("API error handling", () => {
  it("sends an HqError as code, message and fix with its status", async () => {
    const response = await app().inject({ method: "GET", url: "/hq" });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      code: "CONFLICT",
      message: "Project already exists",
      fix: "Open it instead",
    });
  });

  it("hides internals of unexpected errors behind a generic 500", async () => {
    const response = await app().inject({ method: "GET", url: "/boom" });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: "INTERNAL" });
    expect(response.body).not.toContain("secret internal detail");
  });

  it("reports a malformed body as a 400 validation error", async () => {
    const response = await app().inject({
      method: "POST",
      url: "/json",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("labels an oversized body REQUEST_TOO_LARGE and a wrong content type UNSUPPORTED_MEDIA_TYPE", async () => {
    const small = Fastify({ logger: false, bodyLimit: 16 });
    registerErrorHandling(small);
    small.post("/json", (request) => request.body ?? null);
    const tooLarge = await small.inject({
      method: "POST",
      url: "/json",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ pad: "x".repeat(100) }),
    });
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json()).toMatchObject({ code: "REQUEST_TOO_LARGE" });
    const wrongType = await small.inject({
      method: "POST",
      url: "/json",
      headers: { "content-type": "application/xml" },
      payload: "<a/>",
    });
    expect(wrongType.statusCode).toBe(415);
    expect(wrongType.json()).toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });
  });

  it("maps codes to HTTP statuses", () => {
    expect(statusFor("UNAUTHORIZED")).toBe(401);
    expect(statusFor("FORBIDDEN")).toBe(403);
    expect(statusFor("NOT_FOUND")).toBe(404);
    expect(statusFor("ILLEGAL_TRANSITION")).toBe(409);
    expect(statusFor("STORAGE_FAILED")).toBe(500);
  });
});
