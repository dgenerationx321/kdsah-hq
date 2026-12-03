import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HqError, type HqEvent, type PrdUploadBody } from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";

/** Where a project's input lives in HQ's home, and where agents read it in their workspace (ADR 0039). */
export const inputDir = (home: HqHome, projectId: string): string =>
  join(home.projectDir(projectId), "input");
export const WORKSPACE_INPUT = ".hq-input";

const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

/** `Shop PRD (v2).md` → `shop-prd-v2`: a safe file name. */
const fileSlug = (name: string): string =>
  name
    .replace(/\.(md|markdown|txt|pdf)$/iu, "")
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 60) || "document";

/**
 * A PDF's text, page by page (PDF.js, Apache-2.0; ADR 0039). Scanned PDFs without a text layer come back
 * empty and are refused with a plain reason.
 */
export const extractPdfText = async (data: Uint8Array): Promise<string> => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data, useSystemFonts: false });
  const doc = await task.promise;
  try {
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? `${item.str}${item.hasEOL ? "\n" : ""}` : ""))
        .join("")
        .trim();
      pages.push(text);
    }
    return pages.join("\n\n").trim();
  } finally {
    await task.destroy();
  }
};

/**
 * Stores the user's documents under the project in HQ's home (P2-06, ADR 0039): Markdown and pasted text
 * as they are, a PDF as the original plus its text as Markdown. Returns one `prd.ingested` per document;
 * names are numbered after the documents already there, so nothing is overwritten.
 */
export const ingestDocuments = async (
  home: HqHome,
  projectId: string,
  body: PrdUploadBody,
): Promise<HqEvent[]> => {
  const dir = inputDir(home, projectId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let n = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{2}-.+\.md$/u.test(f)).length : 0;
  const events: HqEvent[] = [];
  for (const doc of body.documents) {
    n += 1;
    const base = `${String(n).padStart(2, "0")}-${fileSlug(doc.name)}`;
    let text: string;
    if (doc.kind === "pdf") {
      const bytes = Buffer.from(doc.content, "base64");
      if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
        throw new HqError("VALIDATION_FAILED", `${doc.name} is not a PDF file`, {
          fix: "Send the PDF file itself as base64, or paste its text instead.",
        });
      }
      writeFileSync(join(dir, `${base}.pdf`), bytes, { mode: 0o600 });
      text = await extractPdfText(new Uint8Array(bytes)).catch((error: unknown) => {
        throw new HqError("VALIDATION_FAILED", `${doc.name} could not be read as a PDF`, {
          fix: "Export it again as a PDF with text, or paste its text instead.",
          cause: error,
        });
      });
      if (text === "") {
        throw new HqError("VALIDATION_FAILED", `${doc.name} has no text (a scanned PDF?)`, {
          fix: "Upload a PDF with selectable text, or paste the text instead.",
        });
      }
      text = `<!-- Text taken from ${doc.name} -->\n\n${text}\n`;
    } else {
      text = doc.content.endsWith("\n") ? doc.content : `${doc.content}\n`;
    }
    writeFileSync(join(dir, `${base}.md`), text, { mode: 0o600 });
    events.push({
      type: "prd.ingested",
      source: doc.kind,
      path: `input/${base}.md`,
      sha256: sha256(text),
    });
  }
  return events;
};

/** Writes the approved-or-waiting spec text into HQ's home; returns its path (relative) and hash. */
export const storeSpec = (
  home: HqHome,
  projectId: string,
  version: number,
  markdown: string,
): { path: string; sha256: string } => {
  const dir = inputDir(home, projectId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `spec-${String(version)}.md`;
  writeFileSync(join(dir, name), markdown, { mode: 0o600 });
  return { path: `input/${name}`, sha256: sha256(markdown) };
};

/**
 * Copies the project's input (and specs) into an agent's workspace under `.hq-input/` (ADR 0039): the
 * agent reads it there (HQ's home is outside every agent's file scope); the folder is listed in
 * `.git/info/exclude`, so it is never committed by accident. Returns the folder when there was input.
 */
export const deliverInput = (
  home: HqHome,
  projectId: string,
  workspace: string,
): string | undefined => {
  const from = inputDir(home, projectId);
  const to = join(workspace, WORKSPACE_INPUT);
  rmSync(to, { recursive: true, force: true });
  if (!existsSync(from) || readdirSync(from).length === 0) return undefined;
  cpSync(from, to, { recursive: true });
  return `${WORKSPACE_INPUT}/`;
};
