import { PRD_UPLOAD_LIMITS, type PrdUploadBody } from "@kdsah-hq/shared";

/** The PRD upload in the browser (P3-06 part A): what the route accepts, checked before sending. */

export type UploadDoc = PrdUploadBody["documents"][number];

/** The route's limits, from the one shared source (`PrdUploadBodySchema`, the route's body limit). */
export const UPLOAD_LIMITS = PRD_UPLOAD_LIMITS;

/** Room kept under the body limit for what the JSON does not count. */
const BODY_MARGIN = 64 * 1024;

/** The kind of a chosen file by its name: Markdown and plain text as text, PDF as base64. */
export const kindOf = (name: string): "markdown" | "pdf" | undefined => {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".txt")) {
    return "markdown";
  }
  return undefined;
};

/** Bytes as base64 (chunked, so a large PDF does not overflow the call stack). */
export const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

/** The parts of a `File` read here (tests pass a plain object). */
export interface FileLike {
  name: string;
  size: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type Refusal = "kind" | "empty" | "tooLarge" | "unreadable";
export type ReadResult = { doc: UploadDoc } | { refused: Refusal; name: string };

const HIGH_SURROGATE = /[\uD800-\uDBFF]$/u;

/** A name within the limit that keeps its extension (the server names the stored file from it). */
export const shortName = (name: string): string => {
  // The server counts UTF-16 code units, as `length` does.
  if (name.length <= UPLOAD_LIMITS.maxName) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : "";
  let base = name.slice(0, UPLOAD_LIMITS.maxName - ext.length);
  // Never end on half of a surrogate pair.
  if (HIGH_SURROGATE.test(base)) base = base.slice(0, -1);
  return base + ext;
};

/** Reads one chosen file as the route takes it, or says why it cannot be sent. */
export const readFile = async (file: FileLike): Promise<ReadResult> => {
  const kind = kindOf(file.name);
  if (kind === undefined) return { refused: "kind", name: file.name };
  if (file.size === 0) return { refused: "empty", name: file.name };
  // Refused by size before reading: a huge file is never read into memory.
  const maxBytes = kind === "pdf" ? (UPLOAD_LIMITS.maxContent * 3) / 4 : UPLOAD_LIMITS.maxContent;
  if (file.size > maxBytes) return { refused: "tooLarge", name: file.name };
  let content: string;
  try {
    content =
      kind === "pdf" ? toBase64(new Uint8Array(await file.arrayBuffer())) : await file.text();
  } catch {
    // Moved, deleted or locked since it was chosen.
    return { refused: "unreadable", name: file.name };
  }
  if (content.trim() === "") return { refused: "empty", name: file.name };
  if (content.length > UPLOAD_LIMITS.maxContent) return { refused: "tooLarge", name: file.name };
  return { doc: { name: shortName(file.name), kind, content } };
};

/** Pasted text as a document, named by the user (or a default). */
export const pastedDoc = (
  name: string,
  text: string,
  fallbackName: string,
): UploadDoc | undefined =>
  text.trim() === ""
    ? undefined
    : {
        name: shortName(name.trim() === "" ? fallbackName : name.trim()),
        kind: "paste",
        content: text,
      };

/** The request body's size in bytes, as the server's body limit counts it. */
export const bodyBytes = (docs: readonly UploadDoc[]): number =>
  new TextEncoder().encode(JSON.stringify({ documents: docs })).length;

/** Why the list cannot be sent as it is, or undefined when it can. */
export const listProblem = (
  docs: readonly UploadDoc[],
): "none" | "tooMany" | "tooLarge" | undefined => {
  if (docs.length === 0) return "none";
  if (docs.length > UPLOAD_LIMITS.maxDocuments) return "tooMany";
  if (docs.some((d) => d.content.length > UPLOAD_LIMITS.maxContent)) return "tooLarge";
  // What the server counts: the JSON body in bytes (Hindi text is 3 bytes a character).
  if (bodyBytes(docs) > UPLOAD_LIMITS.maxBodyBytes - BODY_MARGIN) return "tooLarge";
  return undefined;
};

/** A size for people (a PDF's base64 is about 4/3 of the file). */
export const sizeOf = (doc: UploadDoc): number =>
  doc.kind === "pdf"
    ? Math.round((doc.content.length * 3) / 4)
    : new TextEncoder().encode(doc.content).length;

/** Whether new documents can go to the lead now (OQ-25, ADR 0039): not while a spec waits or once approved. */
export const uploadClosed = (
  status: "none" | "waiting" | "approved" | "sent_back" | undefined,
): "waiting" | "approved" | undefined =>
  status === "waiting" ? "waiting" : status === "approved" ? "approved" : undefined;
