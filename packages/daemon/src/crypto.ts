import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** 32 random bytes as base64url (43 characters): daemon, browser and agent tokens. */
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");

export const sha256Hex = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

/** Constant-time string comparison, so token checks do not leak how many characters matched. */
export const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
};

/** A short random id for events (`msg_…`, `thr_…`, `act_…`, `req_…`); fits `OpaqueIdSchema`. */
export const newOpaqueId = (prefix: string): string =>
  `${prefix}_${randomBytes(9).toString("base64url")}`;
