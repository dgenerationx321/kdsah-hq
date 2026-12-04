/**
 * Truecolour in a terminal under the page's CSP (ADR 0053). xterm.js's DOM renderer draws 24-bit colours
 * with inline `style` attributes, which `style-src` forbids (a nonce covers elements, not attributes).
 * The WebGL renderer draws them on a canvas; when WebGL is unavailable, output passes through this filter,
 * which rewrites 24-bit SGR colours to the nearest of the 256 palette colours (drawn with classes).
 */

const ESC = "\u001b";
/** An SGR sequence: ESC [ params m. */
const SGR = new RegExp(`${ESC}\\[([0-9;:]*)m`, "gu");
/** A sequence cut at the end of a chunk: ESC, or ESC [ with parameters but no final byte yet. */
const PARTIAL = new RegExp(`${ESC}(\\[[0-9;:]*)?$`, "u");

/** The 6×6×6 cube's steps and the grey ramp of the xterm 256-colour palette. */
const STEPS = [0, 95, 135, 175, 215, 255];

const nearestStep = (v: number): number => {
  let best = 0;
  for (let i = 1; i < STEPS.length; i += 1) {
    if (Math.abs((STEPS[i] ?? 0) - v) < Math.abs((STEPS[best] ?? 0) - v)) best = i;
  }
  return best;
};

/** The palette index nearest to an RGB colour (cube colours 16–231, greys 232–255). */
export const nearest256 = (r: number, g: number, b: number): number => {
  const [ri, gi, bi] = [nearestStep(r), nearestStep(g), nearestStep(b)];
  const cube = 16 + 36 * ri + 6 * gi + bi;
  const cubeRgb = [STEPS[ri] ?? 0, STEPS[gi] ?? 0, STEPS[bi] ?? 0];
  const grey = Math.round(((r + g + b) / 3 - 8) / 10);
  const greyIndex = Math.min(23, Math.max(0, grey));
  const greyValue = 8 + 10 * greyIndex;
  const distance = (c: number[]): number =>
    ((c[0] ?? 0) - r) ** 2 + ((c[1] ?? 0) - g) ** 2 + ((c[2] ?? 0) - b) ** 2;
  return distance([greyValue, greyValue, greyValue]) < distance(cubeRgb) ? 232 + greyIndex : cube;
};

/** One SGR parameter list with each `38;2;r;g;b` / `48;2;r;g;b` (or `:` forms) made a palette colour. */
const rewrite = (params: string): string => {
  const parts = params.split(/[;:]/u);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if ((p === "38" || p === "48" || p === "58") && parts[i + 1] === "2") {
      const [r, g, b] = [parts[i + 2], parts[i + 3], parts[i + 4]].map((x) => Number(x ?? 0));
      out.push(p, "5", String(nearest256(r ?? 0, g ?? 0, b ?? 0)));
      i += 4;
    } else {
      out.push(p ?? "");
    }
  }
  return out.join(";");
};

/**
 * A stateful filter over a terminal's output stream: rewrites truecolour SGR to the 256 palette and holds
 * back a sequence cut at a chunk's end until the next chunk completes it.
 */
export const createTruecolorFilter = (): ((chunk: string) => string) => {
  let carry = "";
  return (chunk) => {
    let text = carry + chunk;
    carry = "";
    const cut = PARTIAL.exec(text);
    if (cut !== null) {
      carry = cut[0];
      text = text.slice(0, cut.index);
    }
    return text.replace(SGR, (_all, params: string) => `${ESC}[${rewrite(params)}m`);
  };
};
