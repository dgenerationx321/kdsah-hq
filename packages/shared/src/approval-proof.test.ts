import { describe, expect, it } from "vitest";
import { ApprovalProofSchema } from "./api.js";

/** The passkey proof's shape (ADR 0011): roomy enough for every key type a browser may pick. */

const proof = (signature: string) => ({
  challengeId: "apr_123456",
  response: {
    id: "abc",
    rawId: "abc",
    type: "public-key",
    clientExtensionResults: {},
    response: { clientDataJSON: "e30", authenticatorData: "AAAA", signature },
  },
});

describe("ApprovalProofSchema", () => {
  it("takes a post-quantum (ML-DSA-87) signature, about 6200 base64url characters", () => {
    expect(ApprovalProofSchema.safeParse(proof("A".repeat(6170))).success).toBe(true);
  });

  it("still refuses an unbounded one", () => {
    expect(ApprovalProofSchema.safeParse(proof("A".repeat(9000))).success).toBe(false);
  });
});
