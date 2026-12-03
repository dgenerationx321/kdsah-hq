import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HqError, type HqEvent, type PrdUploadBody } from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";

/** Where a project's input lives in HQ's home, and where agents read it in their workspace (ADR 0039). */
export const inputDir = (home: HqHome, projectId: string): string =>
  join(home.projectDir(projectId), "input");
export const WORKSPACE_INPUT = ".hq-input";

/** PDF limits: the daemon parses on its own thread, so a huge file must not stall every agent. */
const MAX_PDF_PAGES = 500;
const MAX_TEXT = 2_000_000;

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
 * A PDF's text, page by page (PDF.js, Apache-2.0; ADR 0039), within the page and text limits. Scanned
 * PDFs without a text layer come back empty and are refused with a plain reason by the caller.
 */
export const extractPdfText = async (data: Uint8Array, name = "The PDF"): Promise<string> => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data, useSystemFonts: false });
  const doc = await task.promise;
  try {
    if (doc.numPages > MAX_PDF_PAGES) {
      throw new HqError(
        "VALIDATION_FAILED",
        `${name} has ${String(doc.numPages)} pages; HQ reads at most ${String(MAX_PDF_PAGES)}`,
        { fix: "Split it into smaller PDFs, or paste the parts the lead needs." },
      );
    }
    const pages: string[] = [];
    let size = 0;
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? `${item.str}${item.hasEOL ? "\n" : ""}` : ""))
        .join("")
        .trim();
      size += text.length;
      if (size > MAX_TEXT) {
        throw new HqError(
          "VALIDATION_FAILED",
          `${name} has more text than HQ reads (2 million characters)`,
          {
            fix: "Split it into smaller PDFs.",
          },
        );
      }
      pages.push(text);
    }
    return pages.join("\n\n").trim();
  } finally {
    await task.destroy();
  }
};

/** The highest document number already in the folder (`NN-…`; specs and answers are not counted). */
const highestNumber = (dir: string): number =>
  existsSync(dir)
    ? Math.max(
        0,
        ...readdirSync(dir).map((f) => {
          const m = /^(\d+)-/u.exec(f);
          return m === null ? 0 : Number(m[1]);
        }),
      )
    : 0;

/**
 * Stores the user's documents under the project in HQ's home (P2-06, ADR 0039): Markdown and pasted text
 * as they are, a PDF as the original plus its text as Markdown. Every document is read and checked first
 * and nothing is written unless all are good; the writes then run without a pause, numbered after the
 * documents already there, so two uploads never share a number. Returns one `prd.ingested` per document.
 */
export const ingestDocuments = async (
  home: HqHome,
  projectId: string,
  body: PrdUploadBody,
): Promise<HqEvent[]> => {
  const ready: {
    name: string;
    kind: PrdUploadBody["documents"][number]["kind"];
    text: string;
    pdf?: Buffer;
  }[] = [];
  for (const doc of body.documents) {
    if (doc.kind !== "pdf") {
      ready.push({
        name: doc.name,
        kind: doc.kind,
        text: doc.content.endsWith("\n") ? doc.content : `${doc.content}\n`,
      });
      continue;
    }
    const bytes = Buffer.from(doc.content, "base64");
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
      throw new HqError("VALIDATION_FAILED", `${doc.name} is not a PDF file`, {
        fix: "Send the PDF file itself as base64, or paste its text instead.",
      });
    }
    const text = await extractPdfText(new Uint8Array(bytes), doc.name).catch((error: unknown) => {
      if (error instanceof HqError) throw error;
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
    ready.push({
      name: doc.name,
      kind: "pdf",
      text: `<!-- Text taken from ${doc.name} -->\n\n${text}\n`,
      pdf: bytes,
    });
  }

  // All good: write them now, with no await in between.
  const dir = inputDir(home, projectId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let n = highestNumber(dir);
  return ready.map((doc): HqEvent => {
    n += 1;
    const base = `${String(n).padStart(2, "0")}-${fileSlug(doc.name)}`;
    if (doc.pdf !== undefined)
      writeFileSync(join(dir, `${base}.pdf`), doc.pdf, { mode: 0o600, flag: "wx" });
    writeFileSync(join(dir, `${base}.md`), doc.text, { mode: 0o600, flag: "wx" });
    return {
      type: "prd.ingested",
      source: doc.kind,
      path: `input/${base}.md`,
      sha256: sha256(doc.text),
    };
  });
};

/** Writes a spec version into HQ's home; returns its path (relative to the project's folder) and hash. */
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

/** Writes the user's answers to a spec version next to it (every answer in full); returns its path. */
export const storeAnswers = (
  home: HqHome,
  projectId: string,
  version: number,
  text: string,
): string => {
  const dir = inputDir(home, projectId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `answers-${String(version)}.md`;
  writeFileSync(join(dir, name), text, { mode: 0o600 });
  return `${WORKSPACE_INPUT}/${name}`;
};

/**
 * Copies the project's input (documents, specs, answers) into an agent's workspace under `.hq-input/`
 * (ADR 0039): agents read it there (HQ's home is outside every agent's file scope); the folder is listed
 * in `.git/info/exclude`. Also used to refresh a running lead's copy when new input or answers arrive.
 * Returns the folder when there was input.
 */
export const deliverInput = (
  home: HqHome,
  projectId: string,
  workspace: string,
): string | undefined => {
  const from = inputDir(home, projectId);
  const to = join(workspace, WORKSPACE_INPUT);
  if (!existsSync(from) || readdirSync(from).length === 0) {
    rmSync(to, { recursive: true, force: true });
    return undefined;
  }
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  return `${WORKSPACE_INPUT}/`;
};

/** Refreshes the input copy in a hired agent's workspace, if it has one yet. */
export const refreshInput = (home: HqHome, projectId: string, agentId: string): void => {
  const workspace = join(home.agentsDir(projectId), agentId);
  if (existsSync(workspace)) deliverInput(home, projectId, workspace);
};
