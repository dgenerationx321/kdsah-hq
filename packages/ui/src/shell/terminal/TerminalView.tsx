import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { TERMINAL_SIZE } from "@kdsah-hq/shared";
import type { TerminalListener } from "../../data/store.js";
import { createTruecolorFilter } from "./colors.js";
import { nonceStyleElements } from "./nonce-styles.js";

nonceStyleElements();

/** How many of the last lines a screen reader can read (refreshed while output arrives). */
const READABLE_LINES = 20;

/** The terminal's colours from the theme tokens (ink navy / warm paper, the status colours as ANSI). */
const themeFromTokens = (): ITheme => {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string): string => css.getPropertyValue(name).trim();
  return {
    background: v("--surface"),
    foreground: v("--text"),
    cursor: v("--accent"),
    cursorAccent: v("--surface"),
    selectionBackground: v("--raised"),
    black: v("--bg"),
    red: v("--danger"),
    green: v("--ok"),
    yellow: v("--accent"),
    blue: v("--info"),
    magenta: v("--info"),
    cyan: v("--info"),
    white: v("--text"),
    brightBlack: v("--text-muted"),
    brightRed: v("--danger"),
    brightGreen: v("--ok"),
    brightYellow: v("--accent"),
    brightBlue: v("--info"),
    brightMagenta: v("--info"),
    brightCyan: v("--info"),
    brightWhite: v("--text"),
  };
};

/** The last lines of the buffer as plain text, for screen readers. */
const lastLines = (terminal: Terminal): string => {
  const buffer = terminal.buffer.active;
  // Up to the cursor's line: the rows below it are empty screen, not output.
  const end = buffer.baseY + buffer.cursorY;
  const lines: string[] = [];
  for (let y = Math.max(0, end - READABLE_LINES + 1); y <= end; y += 1) {
    lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
  }
  return lines.join("\n").trimEnd();
};

/**
 * A read-only terminal (§1.6: nothing the user types reaches an agent's session; ADR 0012, ADR 0053).
 * - The same size as the session and the daemon's mirror (200×50), so a TUI's cursor moves land where
 *   they were meant; the box scrolls instead of reflowing.
 * - Drawn with WebGL (truecolour on a canvas, nothing inline for the CSP to refuse); without WebGL the
 *   DOM renderer draws it, and truecolour is rewritten to the 256 palette first.
 * - Keys never stop at the terminal: Tab and the page's keys work as anywhere else.
 * - Screen readers get the last lines as plain text.
 */
export const TerminalView = ({
  follow,
  label,
}: {
  /** Starts delivering output to the listener; returns how to stop. */
  follow: (listener: TerminalListener) => () => void;
  label: string;
}) => {
  const host = useRef<HTMLDivElement>(null);
  const [readable, setReadable] = useState("");
  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    let disposed = false;
    const cleanup: (() => void)[] = [];
    const start = async (): Promise<void> => {
      // Cell metrics come from the font: measure once JetBrains Mono is there.
      await document.fonts.load("12px 'JetBrains Mono'").catch(() => undefined);
      if (disposed) return;
      const terminal = new Terminal({
        cols: TERMINAL_SIZE.cols,
        rows: TERMINAL_SIZE.rows,
        disableStdin: true,
        cursorBlink: false,
        scrollback: 5000,
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 12,
        theme: themeFromTokens(),
      });
      // Read-only: every key goes on to the page (Tab moves focus, Escape closes the drawer).
      terminal.attachCustomKeyEventHandler(() => false);
      terminal.open(element);
      const input = element.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
      if (input !== null) {
        input.tabIndex = -1;
        input.setAttribute("aria-hidden", "true");
      }
      let filter: ((chunk: string) => string) | undefined;
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
          filter = createTruecolorFilter();
        });
        terminal.loadAddon(webgl);
      } catch {
        filter = createTruecolorFilter();
      }
      let readTimer: ReturnType<typeof setTimeout> | undefined;
      const scheduleRead = (): void => {
        readTimer ??= setTimeout(() => {
          readTimer = undefined;
          setReadable(lastLines(terminal));
        }, 1000);
      };
      const stop = follow((chunk) => {
        if ("reset" in chunk) {
          terminal.reset();
          if (filter !== undefined) filter = createTruecolorFilter();
          return;
        }
        terminal.write(filter === undefined ? chunk.data : filter(chunk.data), scheduleRead);
      });
      const retheme = (): void => {
        terminal.options.theme = themeFromTokens();
      };
      // The theme switch sets data-theme; "system" follows the OS.
      const themeWatch = new MutationObserver(retheme);
      themeWatch.observe(document.documentElement, { attributeFilter: ["data-theme"] });
      const scheme = window.matchMedia("(prefers-color-scheme: light)");
      scheme.addEventListener("change", retheme);
      cleanup.push(() => {
        stop();
        clearTimeout(readTimer);
        themeWatch.disconnect();
        scheme.removeEventListener("change", retheme);
        terminal.dispose();
      });
    };
    void start();
    return () => {
      disposed = true;
      for (const fn of cleanup) fn();
    };
  }, [follow]);
  return (
    <div role="region" aria-label={label} className="flex flex-col gap-1">
      <div
        ref={host}
        className="max-h-80 overflow-auto rounded-sm border border-border bg-surface p-1"
        data-testid="terminal"
      />
      <pre className="sr-only">{readable}</pre>
    </div>
  );
};
