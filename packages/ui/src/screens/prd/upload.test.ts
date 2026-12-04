import { describe, expect, it } from "vitest";
import {
  kindOf,
  listProblem,
  pastedDoc,
  readFile,
  sizeOf,
  toBase64,
  uploadClosed,
  UPLOAD_LIMITS,
  type FileLike,
} from "./upload.js";

/** The PRD upload checked in the browser before it is sent (P3-06 part A, ADR 0039, OQ-25). */

const file = (name: string, content: string | Uint8Array): FileLike => {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  return {
    name,
    size: bytes.length,
    text: () => Promise.resolve(new TextDecoder().decode(bytes)),
    arrayBuffer: () => Promise.resolve(bytes.slice().buffer),
  };
};

describe("reading files", () => {
  it("knows Markdown, plain text and PDF by name", () => {
    expect(kindOf("PRD.MD")).toBe("markdown");
    expect(kindOf("notes.markdown")).toBe("markdown");
    expect(kindOf("tasks.txt")).toBe("markdown");
    expect(kindOf("design.pdf")).toBe("pdf");
    expect(kindOf("mock.png")).toBeUndefined();
  });

  it("reads text as text and a PDF as base64", async () => {
    expect(await readFile(file("prd.md", "# Shop"))).toEqual({
      doc: { name: "prd.md", kind: "markdown", content: "# Shop" },
    });
    const pdf = new Uint8Array([37, 80, 68, 70, 45, 255]);
    const read = await readFile(file("d.pdf", pdf));
    expect(read).toEqual({ doc: { name: "d.pdf", kind: "pdf", content: toBase64(pdf) } });
    expect(atob(toBase64(pdf))).toBe(String.fromCharCode(...pdf));
  });

  it("refuses other kinds and empty files, by name", async () => {
    expect(await readFile(file("mock.png", "x"))).toEqual({ refused: "kind", name: "mock.png" });
    expect(await readFile(file("e.md", ""))).toEqual({ refused: "empty", name: "e.md" });
    expect(await readFile(file("s.md", "  \n "))).toEqual({ refused: "empty", name: "s.md" });
  });

  it("encodes a large PDF without overflowing the stack", () => {
    const big = new Uint8Array(200_000).fill(65);
    expect(toBase64(big).length).toBe(Math.ceil(200_000 / 3) * 4);
  });
});

describe("the list", () => {
  it("names pasted text, by default when left blank", () => {
    expect(pastedDoc("", "  ", "Pasted notes")).toBeUndefined();
    expect(pastedDoc("  ", "Fix the cart", "Pasted notes")).toEqual({
      name: "Pasted notes",
      kind: "paste",
      content: "Fix the cart",
    });
  });

  it("is sent only within the route's limits", () => {
    const doc = { name: "a.md", kind: "markdown" as const, content: "x" };
    expect(listProblem([])).toBe("none");
    expect(listProblem([doc])).toBeUndefined();
    expect(listProblem(Array.from({ length: UPLOAD_LIMITS.maxDocuments + 1 }, () => doc))).toBe(
      "tooMany",
    );
    const half = { ...doc, content: "x".repeat(UPLOAD_LIMITS.maxTotal / 2 + 1) };
    expect(listProblem([half, half])).toBe("tooLarge");
  });

  it("sizes a PDF by its bytes, text by its UTF-8 length", () => {
    expect(sizeOf({ name: "d.pdf", kind: "pdf", content: "AAAA" })).toBe(3);
    expect(sizeOf({ name: "h.md", kind: "markdown", content: "ह" })).toBe(3);
  });
});

describe("when uploading is closed (OQ-25)", () => {
  it("is closed while a spec waits and once it is approved", () => {
    expect(uploadClosed(undefined)).toBeUndefined();
    expect(uploadClosed("none")).toBeUndefined();
    expect(uploadClosed("sent_back")).toBeUndefined();
    expect(uploadClosed("waiting")).toBe("waiting");
    expect(uploadClosed("approved")).toBe("approved");
  });
});
