import { describe, expect, it } from "vitest";
import { capDiff } from "./diff.js";

const file = (path: string, patch?: string) => ({
  path,
  status: "modified" as const,
  additions: 1,
  deletions: 0,
  ...(patch === undefined ? {} : { patch }),
});

describe("capDiff (ADR 0051)", () => {
  const limits = { maxFiles: 3, maxPatchBytes: 10, maxTotalPatchBytes: 15 };
  it("keeps a diff within the limits whole", () => {
    const files = [file("a", "12345"), file("b")];
    expect(capDiff({ base: "b", head: "h", files, limits })).toEqual({
      base: "b",
      head: "h",
      files,
      truncated: false,
    });
  });

  it("drops a patch over the per-file limit but keeps the file and its counts", () => {
    const diff = capDiff({ base: "b", head: "h", files: [file("a", "x".repeat(11))], limits });
    expect(diff.files).toEqual([file("a")]);
    expect(diff.truncated).toBe(true);
  });

  it("stops adding patches at the total limit (bytes, not characters) and at the file limit", () => {
    const diff = capDiff({
      base: "b",
      head: "h",
      files: [file("a", "x".repeat(8)), file("b", "ह".repeat(3)), file("c", "y"), file("d")],
      limits,
    });
    // "ह" is three bytes: 8 + 9 is over 15, so b loses its patch; c still fits.
    expect(diff.files.map((f) => [f.path, f.patch])).toEqual([
      ["a", "x".repeat(8)],
      ["b", undefined],
      ["c", "y"],
    ]);
    expect(diff.truncated).toBe(true);
  });

  it("passes on the provider's own truncation", () => {
    expect(capDiff({ base: "b", head: "h", files: [], providerTruncated: true }).truncated).toBe(
      true,
    );
  });
});
