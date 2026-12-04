import { PR_DIFF_LIMITS, type PrDiff, type PrDiffFile } from "@kdsah-hq/shared";

/**
 * Applies the PR diff limits (ADR 0051) to the files a provider sent: at most `maxFiles` files, a patch
 * over `maxPatchBytes` left out (the file stays listed with its counts), and a patch that would take
 * the total past `maxTotalPatchBytes` left out too (smaller later ones still fit). `truncated` is true when anything was left out, here or by the
 * provider itself (`providerTruncated`).
 */
export const capDiff = (input: {
  base: string;
  head: string;
  files: PrDiffFile[];
  providerTruncated?: boolean;
  limits?: { maxFiles: number; maxPatchBytes: number; maxTotalPatchBytes: number };
}): PrDiff => {
  const limits = input.limits ?? PR_DIFF_LIMITS;
  let truncated = input.providerTruncated === true || input.files.length > limits.maxFiles;
  let total = 0;
  const files = input.files.slice(0, limits.maxFiles).map((file): PrDiffFile => {
    if (file.patch === undefined) return file;
    const bytes = Buffer.byteLength(file.patch, "utf8");
    if (bytes > limits.maxPatchBytes || total + bytes > limits.maxTotalPatchBytes) {
      truncated = true;
      const rest: PrDiffFile = { ...file };
      delete rest.patch;
      return rest;
    }
    total += bytes;
    return file;
  });
  return { base: input.base, head: input.head, files, truncated };
};

/** A commit id as providers and git print it (abbreviated or full). */
export const SHA_PATTERN = /^[0-9a-f]{7,64}$/u;
