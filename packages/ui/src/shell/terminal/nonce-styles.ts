import { getNonce } from "get-nonce";

/** `document.createElement` as a plain function property (one signature, `this` explicit). */
type CreateElement = (
  this: Document,
  tagName: string,
  options?: ElementCreationOptions,
) => HTMLElement;

let installed = false;

/**
 * xterm.js adds `<style>` elements and has no nonce option, while the page's CSP allows inline style
 * elements only with the page's nonce (ADR 0046, ADR 0053). Once the terminal chunk loads, every
 * `<style>` element script creates gets that nonce — the one Radix's scroll lock receives. Parsed HTML is
 * unaffected (it never goes through `createElement`), so markup still cannot carry inline styles.
 */
export const nonceStyleElements = (): void => {
  if (installed) return;
  installed = true;
  const proto = Document.prototype as unknown as { createElement: CreateElement };
  const original = proto.createElement;
  proto.createElement = function createElement(this: Document, tagName, options) {
    const element = original.call(this, tagName, options);
    if (tagName.toLowerCase() === "style") {
      const nonce = getNonce();
      if (nonce !== undefined) element.setAttribute("nonce", nonce);
    }
    return element;
  };
};
