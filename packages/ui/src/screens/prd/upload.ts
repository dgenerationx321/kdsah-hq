import type { PrdUploadBody } from "@kdsah-hq/shared";

/** The PRD upload in the browser (P3-06 part A): what the route accepts, checked before sending. */

export type UploadDoc = PrdUploadBody["documents"][number];

/** The route's limits (`PrdUploadBodySchema`, the 16 MB body limit of `POST /prd`). */
export const UPLOAD_LIMITS = {
  maxDocuments: 10,
  maxName: 120,
  /** One document's content (PDF as base64). */
  maxContent: 14_000_000,
  /** Every document's content together, under the request body limit with room for the JSON. */
  maxTotal: 15_000_000,
} as const;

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

export type ReadResult =
  { doc: UploadDoc } | { refused: "kind" | "empty" | "tooLarge"; name: string };

/** Reads one chosen file as the route takes it, or says why it cannot be sent. */
export const readFile = async (file: FileLike): Promise<ReadResult> => {
  const kind = kindOf(file.name);
  if (kind === undefined) return { refused: "kind", name: file.name };
  if (file.size === 0) return { refused: "empty", name: file.name };
  const content =
    kind === "pdf" ? toBase64(new Uint8Array(await file.arrayBuffer())) : await file.text();
  if (content.trim() === "") return { refused: "empty", name: file.name };
  if (content.length > UPLOAD_LIMITS.maxContent) return { refused: "tooLarge", name: file.name };
  return { doc: { name: file.name.slice(0, UPLOAD_LIMITS.maxName), kind, content } };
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
        name: (name.trim() === "" ? fallbackName : name.trim()).slice(0, UPLOAD_LIMITS.maxName),
        kind: "paste",
        content: text,
      };

/** Why the list cannot be sent as it is, or undefined when it can. */
export const listProblem = (
  docs: readonly UploadDoc[],
): "none" | "tooMany" | "tooLarge" | undefined => {
  if (docs.length === 0) return "none";
  if (docs.length > UPLOAD_LIMITS.maxDocuments) return "tooMany";
  if (docs.reduce((n, d) => n + d.content.length, 0) > UPLOAD_LIMITS.maxTotal) return "tooLarge";
  return undefined;
};

/** A size for people: "12 KB", "1.4 MB" (a PDF's base64 is about 4/3 of the file). */
export const sizeOf = (doc: UploadDoc): number =>
  doc.kind === "pdf"
    ? Math.round((doc.content.length * 3) / 4)
    : new TextEncoder().encode(doc.content).length;

/** Whether new documents can go to the lead now (OQ-25, ADR 0039): not while a spec waits or once approved. */
export const uploadClosed = (
  status: "none" | "waiting" | "approved" | "sent_back" | undefined,
): "waiting" | "approved" | undefined =>
  status === "waiting" ? "waiting" : status === "approved" ? "approved" : undefined;
