import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";

/** At most this much of a transcript is read per call; the rest waits for the next call. */
const MAX_READ = 8 * 1024 * 1024;

/**
 * The complete JSON lines of a transcript after `offset`, and the offset to resume from (§1.14).
 * The CLI may be appending right now, so a partial last line is left for the next call; a line that is
 * not JSON is skipped. A transcript that shrank (rotated or rewritten) is read from the start.
 */
export const readJsonLines = (
  path: string,
  offset: number,
): { values: unknown[]; nextOffset: number } => {
  if (!existsSync(path)) return { values: [], nextOffset: offset };
  const size = statSync(path).size;
  const start = offset > size ? 0 : offset;
  const length = Math.min(size - start, MAX_READ);
  if (length <= 0) return { values: [], nextOffset: start };
  const buffer = Buffer.alloc(length);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buffer, 0, length, start);
  } finally {
    closeSync(fd);
  }
  const end = buffer.lastIndexOf(0x0a) + 1; // bytes up to the last complete line
  const values: unknown[] = [];
  for (const line of buffer.subarray(0, end).toString("utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      values.push(JSON.parse(line));
    } catch {
      // not JSON: skip it
    }
  }
  return { values, nextOffset: start + end };
};
