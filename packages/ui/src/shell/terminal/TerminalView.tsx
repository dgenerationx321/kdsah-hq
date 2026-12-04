import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import type { TerminalListener } from "../../data/store.js";
import { nonceStyleElements } from "./nonce-styles.js";

nonceStyleElements();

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

/**
 * A read-only terminal (§1.6: nothing the user types reaches an agent's session; ADR 0012): it shows
 * what `follow` delivers — the history first, then chunks — and clears when told to (a reconnect sends
 * the history again). Mounted only while visible; disposed with the drawer.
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
  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const terminal = new Terminal({
      disableStdin: true,
      cursorBlink: false,
      convertEol: true,
      scrollback: 5000,
      fontFamily: "'JetBrains Mono', ui-monospace, monospace",
      fontSize: 12,
      theme: themeFromTokens(),
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element);
    fit.fit();
    const stop = follow((chunk) => {
      if ("reset" in chunk) terminal.reset();
      else terminal.write(chunk.data);
    });
    // The theme switch flips attributes on <html>; the terminal follows it.
    const themeWatch = new MutationObserver(() => {
      terminal.options.theme = themeFromTokens();
    });
    themeWatch.observe(document.documentElement, { attributes: true });
    const resize = new ResizeObserver(() => {
      fit.fit();
    });
    resize.observe(element);
    return () => {
      stop();
      themeWatch.disconnect();
      resize.disconnect();
      terminal.dispose();
    };
  }, [follow]);
  return (
    <div
      ref={host}
      role="log"
      aria-label={label}
      className="h-72 overflow-hidden rounded-sm border border-border bg-surface p-1"
      data-testid="terminal"
    />
  );
};
