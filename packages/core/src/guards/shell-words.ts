/** The last part of a path, for either slash. */
export const baseName = (p: string): string => p.replace(/\\/g, "/").split("/").at(-1) ?? p;
