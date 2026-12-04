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
3. **The terminal under the CSP** (part B). Each `<style>` element created while xterm.js runs gets the
   page's CSP nonce, the same nonce Radix's scroll lock receives. The CSP keeps `style-src 'self'
'nonce-…'`, with no `unsafe-inline`. Parsed HTML still cannot carry inline styles. Only script that
   already runs in the page can create a nonced element, and such script could do worse anyway. The
   terminal is read-only: no input reaches the session (§1.6, ADR 0012).
4. **Secrets in the connect form.** The secret lives only in an uncontrolled password field. It is never
   in React state, a store or storage, and the field is emptied the moment the request leaves.

## Consequences

- The drawer shows exactly the handoff the gates and the lead read.
- The ADR 0050 hotkey table now reads "select the nth agent and open its drawer".

## Spec sections changed

- §2.3 gains the handoff read.
