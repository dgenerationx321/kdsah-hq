import { closeSync, existsSync, openSync, readSync, statSync, type Stats } from "node:fs";
import { StringDecoder } from "node:string_decoder";

/** At most this much is read per poll, so a large backlog never needs one huge buffer. */
const MAX_READ = 1024 * 1024;

const statOf = (path: string): Stats | undefined => {
  try {
    return statSync(path);
  } catch {
    return undefined; // missing (not created yet, or being replaced)
  }
};

/**
 * Follows a growing log file from its current end, calling `fn` with each new piece of text. Decodes
 * across reads, so a multibyte character split between two polls stays intact. A replaced file (a new
 * session's log: another inode) or a truncated one is followed from its start, so a restart's first
 * output is never skipped. A failing poll is reported to `onError` and retried, never thrown from the
 * timer. Returns a function that stops following.
 */
export const tailFile = (
  path: string,
  fn: (chunk: string) => void,
  options: { pollMs?: number; onError?: (error: unknown) => void } = {},
): (() => void) => {
  const first = statOf(path);
  let offset = first?.size ?? 0;
  let ino = first?.ino;
  let decoder = new StringDecoder("utf8");
  const restart = (newIno: number | undefined): void => {
    offset = 0;
    ino = newIno;
    decoder = new StringDecoder("utf8");
  };
  const poll = (): void => {
    const stat = statOf(path);
    if (stat === undefined) return;
    if (stat.ino !== ino || stat.size < offset) restart(stat.ino);
    if (stat.size === offset) return;
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(Math.min(stat.size - offset, MAX_READ));
      const read = readSync(fd, buffer, 0, buffer.length, offset);
      offset += read;
      const text = decoder.write(buffer.subarray(0, read));
      if (text !== "") fn(text);
    } finally {
      closeSync(fd);
    }
  };
  const timer = setInterval(() => {
    try {
      poll();
    } catch (error) {
      options.onError?.(error);
    }
  }, options.pollMs ?? 100);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
};

/**
 * The last `maxBytes` of a log file as text, starting at a line start when the file was cut (so the
 * first line is never a fragment); "" when the file does not exist.
 */
export const readTail = (path: string, maxBytes: number): string => {
  if (!existsSync(path) || maxBytes <= 0) return "";
  const size = statSync(path).size;
  const start = Math.max(0, size - maxBytes);
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(size - start);
    const read = readSync(fd, buffer, 0, buffer.length, start);
    let bytes = buffer.subarray(0, read);
    if (start > 0) {
      const newline = bytes.indexOf(0x0a);
      bytes = newline === -1 ? bytes.subarray(bytes.length) : bytes.subarray(newline + 1);
    }
    return new StringDecoder("utf8").end(bytes);
  } finally {
    closeSync(fd);
  }
};
