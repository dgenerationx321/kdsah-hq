import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hasDisplay, openInBrowser, openerFor } from "./browser.js";

describe("browser opener (P1-18)", () => {
  const url = "http://localhost:7420/passkeys#t=abc_-123";

  it("uses rundll32 by its full path on Windows, never a bare name a project folder could shadow", () => {
    const opener = openerFor("win32", { SystemRoot: "C:\\Windows" });
    expect(opener.command).toBe(join("C:\\Windows", "System32", "rundll32.exe"));
    expect(opener.args(url)).toEqual(["url.dll,FileProtocolHandler", url]);
  });

  it("uses open on macOS and xdg-open elsewhere, with the URL as one argument (no shell)", () => {
    expect(openerFor("darwin")).toMatchObject({ command: "open" });
    expect(openerFor("darwin").args(url)).toEqual([url]);
    expect(openerFor("linux")).toMatchObject({ command: "xdg-open" });
    expect(openerFor("linux").args(url)).toEqual([url]);
  });

  it("does not start xdg-open on Linux with no display, so the caller prints the link (ADR 0068)", async () => {
    expect(hasDisplay("linux", {})).toBe(false);
    expect(hasDisplay("linux", { DISPLAY: ":0" })).toBe(true);
    expect(hasDisplay("linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
    expect(hasDisplay("win32", {})).toBe(true);
    expect(hasDisplay("darwin", {})).toBe(true);
    expect(await openInBrowser(url, "linux", {})).toBe(false);
  });
});
