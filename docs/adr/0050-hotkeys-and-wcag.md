# ADR 0050: Hotkeys scoped per WCAG 2.1.4; the command palette and the emergency stop dialog

Date: 2026-12-04 · Status: Accepted · Phase plan: docs/plans/phase-3.md §2.6, P3-04 (docs/plans/p3-04-shell.md)

## Context

§1.15 gives the page six hotkeys: `1`–`9` select an agent, `N` jumps to Needs you, `Tab` switches office
↔ dashboard, `Space` pauses / resumes all agents, `Shift`+`Esc` is the emergency stop (with a confirm)
and `/` opens the command palette. Taken literally they collide with the keyboard itself: `Tab` is how
keyboard users move between controls, `Space` presses the focused button, and single character keys
fire while someone types or uses speech input. WCAG 2.1.4 (Character Key Shortcuts) asks that such
shortcuts can be turned off, remapped, or work only while their component has focus.

## Decision

1. **Where a key counts** (`decideHotkey`, unit-tested): focus is classified as the page body (nothing
   focused, or later the office canvas), the page heading (focused after a navigation, ADR 0049), a
   control, an editable field, or an open dialog.
   - `Tab` acts only on the page body. From the heading it moves into the page, so after `Tab` switches
     office and dashboard the next `Tab` reaches the controls: never a keyboard trap (WCAG 2.1.2).
     `Shift`+`Tab` is never taken.
   - `Space` acts on the body or the heading; on a control it presses the control.
   - `1`–`9`, `N` and `/` act anywhere but an editable field. `N` also matches its physical key on
     layouts without a Latin N.
   - No hotkey fires inside a dialog, with Ctrl / Alt / Meta held, while text is being composed, or on
     key repeat.
   - `Shift`+`Esc` works everywhere except inside a dialog (where Escape belongs to the dialog), even
     after a tooltip took Escape.
2. **Turning them off:** a "Keyboard shortcuts" switch beside theme, language and motion (kept in this
   browser, OQ-28's browser preferences; Settings shows it in P3-09) turns off every hotkey except the
   emergency stop. A safety stop is not a character key and must stay one keypress away. Key caps
   hide while the shortcuts are off.
3. **Every hotkey has a visible twin:** the HUD's "Pause all" (`Space`), "Commands" (`/`) and
   "Emergency stop" (`Shift`+`Esc`); the navigation's Office / Home (`Tab`) and Inbox (`N`); Home's team
   rows (`1`–`9`). Each carries a key cap hidden from assistive technology, and `aria-keyshortcuts`
   where the key works with that control focused (not `Tab`, which a focused link keeps).
4. **Meaning per page:**
   - In a project, `1`–`9` select the nth team member (hire time, then id) and show them on Home. The
     agent drawer of P3-07 opens the selected one.
   - In the Lobby, `Space` pauses every running project, or resumes every paused one when none runs;
     `N` opens the Inbox of the first project that needs the user; `Tab` keeps its browser meaning.
5. **Command palette:** a dialog with a combobox and a listbox (ARIA 1.2), filtering commands whose
   label holds every typed word. The commands: go to each screen, open each project, pause / resume,
   emergency stop, select each agent, theme, language and the shortcut switch. The hotkey of a command
   is shown beside it.
6. **Emergency stop dialog:** it names what stops: in a project, its running agents by name and role,
   with a scope choice "This project" / "Every project"; in the Lobby, every project with its running
   count.
   - Cancel has the focus, so a stray Enter stops nothing. "Stop now" calls the project's or the global
     `emergency-stop` (§2.3).
   - Without live data it never claims nothing runs: it shows the last count, or says it cannot see.
   - A route change closes it, so it never silently changes what it would stop.
   - Projects where an agent could not be stopped are named. They stay paused.
   - The status arrives from the stream (ADR 0049) as "Stopped (emergency)".

## Consequences

- Keyboard and screen-reader users keep `Tab` and `Space`, and typing never triggers an action. The game
  feel of one-key commands stays for everyone else.
- §1.15's hotkey table gains a note pointing here.
