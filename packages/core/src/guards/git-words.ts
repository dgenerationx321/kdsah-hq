/** Small readers for git words shared by the git checks. */

export const refName = (ref: string): string =>
  ref.replace(/^refs\/heads\//, "").replace(/^heads\//, "");
export const looksLikeUrl = (s: string): boolean =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^[^@/\s]+@[^:/\s]+:/.test(s) || s.includes("::");
