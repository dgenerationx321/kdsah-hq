/** HTTP pieces both provider clients share (ADR 0020, ADR 0021). */

export const MAX_CACHED = 500;
export const RETRYABLE = new Set([502, 503, 504]);

/** The `rel="next"` address of a `Link` header. */
export const nextLink = (link: string | null): string | undefined =>
  link
    ?.split(",")
    .map((part) => /<([^>]+)>;\s*rel="next"/u.exec(part)?.[1])
    .find((url) => url !== undefined);

export const REDIRECTS = new Set([301, 302, 303, 307, 308]);
export const MAX_HOPS = 3;

/** A redirect's target as an absolute address, or `undefined` when it has none or a broken one. */
export const resolveLocation = (location: string | null, from: string): string | undefined => {
  if (location === null) return undefined;
  try {
    return new URL(location, from).toString();
  } catch {
    return undefined;
  }
};
