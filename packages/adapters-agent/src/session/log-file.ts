import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

/**
 * Follows a growing log file from its current end, calling `fn` with each new piece of text. Decodes
 * across reads, so a multibyte character split between two polls stays intact; a truncated or
 * recreated file is followed from its start. Returns a function that stops following.
 */
export const tailFile = (path: string, fn: (chunk: string) => void, pollMs = 100): (() => void) => {
  let offset = existsSync(path) ? statSync(path).size : 0;
  let decoder = new StringDecoder("utf8");
  const timer = setInterval(() => {
    if (!existsSync(path)) return;
    const size = statSync(path).size;
    if (size < offset) {
      offset = 0;
      decoder = new StringDecoder("utf8");
    }
    if (size === offset) return;
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(size - offset);
      const read = readSync(fd, buffer, 0, buffer.length, offset);
      offset += read;
      const text = decoder.write(buffer.subarray(0, read));
      if (text !== "") fn(text);
    } finally {
      closeSync(fd);
    }
  }, pollMs);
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
