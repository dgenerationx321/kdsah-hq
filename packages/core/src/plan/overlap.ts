import picomatch from "picomatch";

/** The part of a glob before its first wildcard, as path segments (`src/api/**` → `src/api`). */
const staticBase = (pattern: string): string[] => {
  const segments = pattern.split("/");
  const fixed: string[] = [];
  for (const segment of segments) {
    if (/[*?[\]{}!()]/u.test(segment)) break;
    fixed.push(segment);
  }
  return fixed;
};

const isGlob = (pattern: string): boolean => picomatch.scan(pattern).isGlob;

const isPrefix = (a: readonly string[], b: readonly string[]): boolean =>
  a.length <= b.length && a.every((segment, i) => segment === b[i]);

/**
 * Whether two path patterns (literal paths or globs, relative to the repo) can name a common file. It
 * errs on the side of "yes" — two globs overlap when one's fixed part contains the other's — because a
 * missed overlap lets two agents edit one file at once, while a false one only asks the lead to add a
 * need or a shared entry (ADR 0026).
 */
export const patternsOverlap = (a: string, b: string): boolean => {
  const aGlob = isGlob(a);
  const bGlob = isGlob(b);
  if (!aGlob && !bGlob) return a === b;
  if (aGlob && !bGlob) return picomatch(a, { dot: true })(b);
  if (!aGlob && bGlob) return picomatch(b, { dot: true })(a);
  // Two globs that end in different fixed extensions (`**/*.css`, `**/*.ts`) never share a file.
  const extA = fixedExtension(a);
  const extB = fixedExtension(b);
  if (extA !== undefined && extB !== undefined && extA !== extB) return false;
  const baseA = staticBase(a);
  const baseB = staticBase(b);
  return isPrefix(baseA, baseB) || isPrefix(baseB, baseA);
};

/** `.css` for `src/**\/*.css`; undefined when the last segment has no single fixed extension. */
const fixedExtension = (pattern: string): string | undefined => {
  const last = pattern.split("/").at(-1) ?? "";
  if (/[{}()[\]]/u.test(last)) return undefined;
  return /\*\.([A-Za-z0-9]+)$/u.exec(last)?.[1]?.toLowerCase();
};

/** The first pair of patterns from two lists that overlap, if any (for a plain message). */
export const firstOverlap = (
  a: readonly string[],
  b: readonly string[],
): { a: string; b: string } | undefined => {
  for (const pa of a) {
    for (const pb of b) if (patternsOverlap(pa, pb)) return { a: pa, b: pb };
  }
  return undefined;
};
