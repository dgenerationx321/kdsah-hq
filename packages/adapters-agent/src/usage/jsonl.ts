import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";

/** At most this much of a transcript is read per call; the rest waits for the next call. */
const MAX_READ = 8 * 1024 * 1024;

export interface JsonLine {
  value: unknown;
  /** Byte offset where this line starts. */
  start: number;
  /** Byte offset just after this line's newline. */
  end: number;
}

/** Windows scanned for the end of an oversized line per call before giving up on it (bounded work). */
const MAX_SCAN_WINDOWS = 4;

const readAt = (fd: number, position: number, length: number): Buffer => {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, position);
  return buffer.subarray(0, read);
};

/** The offset just after the next newline at or after `from`, or undefined if none is written yet. */

const nextLineEnd = (fd: number, from: number, size: number, chunk: number): number | undefined => {
  const limit = Math.min(size, from + chunk * MAX_SCAN_WINDOWS);
  for (let position = from; position < limit; position += chunk) {
    const bytes = readAt(fd, position, Math.min(chunk, size - position));
    const newline = bytes.indexOf(0x0a);
    if (newline !== -1) return position + newline + 1;
  }
  return undefined;
};

/**
 * The complete JSON lines of a transcript after `offset`, with their byte ranges, and the offset to
 * resume from (§1.14). The CLI may be appending right now, so a partial last line is left for the next
 * call; a line that is not JSON is skipped; a single line larger than the read window (a pasted image
 * in a tool result) is skipped whole instead of stalling the cursor. A transcript that shrank
 * (rewritten) is read from the start.
 */
export const readJsonLines = (
  path: string,
  offset: number,
  maxRead = MAX_READ,
): { lines: JsonLine[]; nextOffset: number } => {
  if (!existsSync(path)) return { lines: [], nextOffset: offset };
  const size = statSync(path).size;
  const start = offset > size ? 0 : offset;
  if (size - start <= 0) return { lines: [], nextOffset: start };
  const fd = openSync(path, "r");
  try {
    const buffer = readAt(fd, start, Math.min(size - start, maxRead));
    const complete = buffer.lastIndexOf(0x0a) + 1; // bytes up to the last complete line
    if (complete === 0) {
      // No newline in the whole window: either a partial line still being written, or one huge line.
      if (size - start <= maxRead) return { lines: [], nextOffset: start };
      const end = nextLineEnd(fd, start + buffer.length, size, maxRead);
      if (end !== undefined) return { lines: [], nextOffset: end };
      // Still no newline after the scan window: skip what was scanned (the rest of that line is not
      // JSON and is skipped next time), so one crafted line never stalls the cursor or the daemon.
      const scanned = Math.min(size, start + buffer.length + maxRead * MAX_SCAN_WINDOWS);
      return { lines: [], nextOffset: scanned >= size ? start : scanned };
    }
    const lines: JsonLine[] = [];
    let lineStart = 0;
    while (lineStart < complete) {
      const newline = buffer.indexOf(0x0a, lineStart);
      const text = buffer.subarray(lineStart, newline).toString("utf8");
      if (text.trim() !== "") {
        try {
          lines.push({
            value: JSON.parse(text),
            start: start + lineStart,
            end: start + newline + 1,
          });
        } catch {
          // not JSON: skip it
        }
      }
      lineStart = newline + 1;
    }
    return { lines, nextOffset: start + complete };
  } finally {
    closeSync(fd);
  }
};
