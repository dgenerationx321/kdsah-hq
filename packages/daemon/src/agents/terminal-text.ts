/* eslint-disable no-control-regex -- terminal escape sequences start with ESC (U+001B) and BEL (U+0007) */

/** Cursor moves that place text on another row: a full-screen UI redraws with these, not newlines. */
const CURSOR_MOVE = /\u001b\[[0-9;]*[HfdEF]/gu;
/** Control sequences (CSI): ESC [ parameters, intermediates, final byte. */
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/gu;
/** Operating-system commands (window titles, hyperlinks), ended by BEL or ESC \. */
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/gu;
/** Character-set selection and other two-character escapes. */
const SHORT = /\u001b[()][0-9A-Za-z]|\u001b[78=>]/gu;

/**
 * The last lines of a CLI's terminal output as plain text (ADR 0033 §1): cursor moves become line breaks
 * (so a redrawn screen is still many lines), every other escape sequence is removed, and only the last
 * `lines` lines are kept — the CLI's own status line, never the code or test output above it.
 */
export const lastTerminalLines = (text: string, lines = 12): string =>
  text
    .replaceAll(CURSOR_MOVE, "\n")
    .replaceAll(OSC, "")
    .replaceAll(CSI, "")
    .replaceAll(SHORT, "")
    .split(/\r\n|\r|\n/u)
    .filter((line) => line.trim() !== "")
    .slice(-lines)
    .join("\n");
