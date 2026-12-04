# ADR 0053: The agent drawer, the handoff read, the terminal under the CSP

Date: 2026-12-04 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-07 (docs/plans/p3-07-team.md)

## Context

§1.15 gives each agent a drawer: live terminal, task, messages, cost. Three small gaps:

- The drawer shows the task's last handoff. No projection keeps handoffs; the daemon reads the latest
  `handoff.written` from the event store when an agent asks (`get_my_task`).
- ADR 0050 said `1`–`9` select an agent "and show them on Home", and that the drawer of this task opens
  the selected one.
- xterm.js (§1.20) adds `<style>` elements and has no nonce option, while the page's CSP allows inline
  style elements only with the page's nonce (ADR 0046).

## Decision

1. **`GET /api/projects/:id/tasks/:taskId/handoff`.** The task's latest handoff (summary, how to test,
   risky, left out, who and when), read the same way `get_my_task` reads it. 404 while there is none,
   400 for a malformed task id. Read only, and token-only like every API route.
2. **The drawer opens on the current screen.** A Team row, a Home "Now" row, `1`–`9` and the command
   palette select the agent and open its drawer where the user is. Leaving the page closes it. The keys'
   WCAG rules are unchanged (no key fires in a dialog). The drawer is its own lazy chunk, loaded when it
   first opens.
3. **The terminal under the CSP** (part B).
   - **Style elements:** xterm.js adds `<style>` elements, lazily as it renders, and has no nonce option.
     Once the terminal chunk has loaded, every `<style>` element that script creates for the rest of the
     page's life gets the page's CSP nonce (the one Radix's scroll lock receives).
     - The CSP keeps `style-src 'self' 'nonce-…'`, with no `unsafe-inline`.
     - Parsed HTML and `innerHTML` still cannot add a style element.
     - The consequence: a JSX `<style>` or a library injecting CSS would also pass from then on. The UI
       has none, and terminal output cannot reach CSS text (xterm.js parses colours to `#rrggbb`).
   - **Truecolour:** a nonce never covers style _attributes_, and xterm.js's DOM renderer draws 24-bit
     colours with them. The terminal therefore draws with `@xterm/addon-webgl` 0.19.0 (MIT, pinned), on
     a canvas. Without WebGL, the DOM renderer draws instead, and truecolour SGR is first rewritten to the
     nearest 256-palette colour (drawn with classes). A sequence split between chunks is held until it
     completes.
   - **Size:** the view is the session's size, 200×50 (`TERMINAL_SIZE` in shared, used by tmux,
     node-pty, the daemon's mirror and the browser). A TUI's cursor moves therefore land where they were
     meant, and the box scrolls instead of reflowing.
   - **History frames:** the hub marks a `term` message `history: true`, and the client clears before
     it. A reconnect, a resync, a second view of the same agent (it follows again) or a stale chunk from
     an earlier subscription therefore never doubles the output.
   - **Read-only:** stdin is disabled. Every key goes on to the page (Tab moves focus, Escape closes the
     drawer). The input textarea is hidden from tabbing and from screen readers, which read the last
     lines as plain text instead.
4. **Secrets in the connect form.** The secret lives only in an uncontrolled password field. It is never
   in React state, a store or storage, and the field is emptied the moment the request leaves.

## Consequences

- The drawer shows exactly the handoff the gates and the lead read.
- The ADR 0050 hotkey table now reads "select the nth agent and open its drawer".

## Spec sections changed

- §2.3 gains the handoff read.
