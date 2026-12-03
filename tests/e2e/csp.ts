import type { Page } from "@playwright/test";

/**
 * Collects every CSP violation the page reports: the `securitypolicyviolation` events (the init script
 * runs before the document parses) and Chromium's console messages for them. Reading waits two frames,
 * since the events arrive after the action that caused them.
 */
export const watchCsp = async (page: Page): Promise<() => Promise<string[]>> => {
  const consoleViolations: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/iu.test(message.text())) consoleViolations.push(message.text());
  });
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __csp: string[] }).__csp = seen;
    document.addEventListener("securitypolicyviolation", (event) => {
      seen.push(`${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
  return async () => {
    const events = await page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve((window as unknown as { __csp: string[] }).__csp);
            });
          });
        }),
    );
    return [...events, ...consoleViolations];
  };
};
