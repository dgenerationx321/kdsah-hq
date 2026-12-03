import type { Page } from "@playwright/test";

/**
 * Collects every CSP violation the page reports (the browser fires `securitypolicyviolation` for each
 * blocked script, style, font or connection), so a test can assert there were none.
 */
export const watchCsp = async (page: Page): Promise<() => Promise<string[]>> => {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __csp: string[] }).__csp = seen;
    document.addEventListener("securitypolicyviolation", (event) => {
      seen.push(`${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
};
