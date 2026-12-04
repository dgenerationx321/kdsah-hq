# P3-07 Team, the agent drawer, accounts

Spec: full-project.md §1.6 (agents, accounts and auth, sign-in queue, the fixed nudge), §1.12 (stop one
agent), §1.14 (cost per agent), §1.15 (Team screen, agent drawer: live terminal, task, messages, cost),
§1.16 (terminals mounted only when visible, history from the server buffer), §2.1 (agent states), §2.3
(accounts, sign-in queue, agent stop, `sub-term` / `term`); ADR 0010 (secrets and accounts), ADR 0012
(terminal mirrors), ADR 0044 (stop one agent), ADR 0046 (CSP), ADR 0050 (hotkeys `1`–`9`);
docs/plans/phase-3.md P3-07.
Branch: `feat/p3-team` (part A), `feat/p3-terminal` (part B)
Status: In progress
Stopped at / next step: part A merged (PR #75); part B in review (PR open).

Two PRs:

- **A — Team and the drawer:** the Team screen (agents by role, state, tier, account, cost; hiring and
  the sign-in queue), accounts (connect, list), the agent drawer (task, last handoff, messages, cost,
  stop the agent) opened from Team, Home and the `1`–`9` keys.
- **B — the live terminal:** xterm.js in the drawer, mounted only while the drawer is open, history then
  chunks over the existing WebSocket (`sub-term` / `term`, ADR 0012).

## Design (ADR 0053)

### Team screen (A)

- `/p/:id/team`: agents grouped by role (lead first, then workers, then gate roles), each row: name,
  state with shape + label (§2.1, reason when paused or offline), model tier, CLI, account label, cost
  (API spend or "API-equivalent" for subscription use, ADR 0032), current task. A row opens the drawer.
- **Hiring:** agents in `provisioning` / `signing_in` show as being hired; the approved team's roles
  with no agent yet are listed as "to hire" (from `approvedTeam`).
- **Sign-in queue** (§1.6): `GET /api/projects/:id/signin-queue` (re-read when `signins` or `agents`
  change): each agent still to sign in, its CLI and account, its status (needed / started / failed with
  the detail) and what to run.
- **Accounts:** `GET /api/accounts` (label, provider, kind, whether a secret is stored); a connect form:
  provider, kind (the provider's kinds), label, the secret (a password field, never kept: cleared on
  send and on close, not in any store or storage), GitLab base URL, "only this project" for git tokens.
  Subscription / OAuth kinds take no secret (the CLI holds the login; they appear in the sign-in queue).

### Agent drawer (A)

- A side sheet (Radix Dialog, modal, focus trapped, Escape closes) over any project screen; the URL
  does not change. Opened by: a Team row, a Home "Now" row, `1`–`9` (ADR 0050 said the drawer opens the
  selected agent: the key now selects and opens it on the current screen), the command palette.
- Contents: name, role, state; the current task (title, status, branch, PR) and its **last handoff**
  (summary, how to test, risky, left out) from `GET /api/projects/:id/tasks/:taskId/handoff` (new, ADR
  0053: the latest `handoff.written`, read from the event store like `get_my_task`); **messages** to and
  from the agent, newest first, paged (`GET /messages?agent=`); **cost** (tokens, API spend,
  equivalent); **Stop this agent** with a confirmation that says what happens (ADR 0044: it leaves the
  team, its task returns to todo with the branch kept, the lead is told); the lead cannot be stopped (the
  button explains: pause the project instead).

### Live terminal (B)

- `@xterm/xterm` 6.0.0 (MIT), pinned, in the drawer's lazy chunk, read-only (no input: §1.6 only the fixed
  nudge is ever typed, by HQ itself). The store gains `terminal(projectId, agentId, listener)`: the first
  listener subscribes (`sub-term`), the last one unsubscribes; a reconnect or resync re-subscribes and
  tells listeners to clear before the history arrives again.
- **CSP (ADR 0046):** xterm.js adds `<style>` elements and has no nonce option. The terminal module gives
  each `<style>` element created while it runs the page's CSP nonce (the same one Radix uses), so the CSP
  stays `style-src 'self' 'nonce-…'` with no `unsafe-inline`. Recorded in ADR 0053.
- Theme from the tokens (ink navy / warm paper, the status colours as ANSI); JetBrains Mono; follows
  the theme switch; Windows' node-pty note ("agents stop with HQ on Windows") shown from the snapshot's
  `sessions`.

## Tests

- A: role grouping, to-hire roles, cost text (unit); the handoff route (daemon); connect form payloads
  (unit); e2e: Team screen and drawer from a row and from `2`, messages listed, stop confirm (refused for
  the lead), an account connected (the secret never shows again), screenshots light / dark, English /
  Hindi.
- B: the store's terminal subscription (unit, fake socket: subscribe once, re-subscribe after reconnect
  with a clear); e2e: a seeded terminal history appears in the drawer under the CSP.

## Notes from building part A

- The agent drawer is its own lazy chunk; first load 167 kB gzipped (budget 180 kB).
- `agents/task-flow.test.ts` (the flake noted in P3-06): its flows wait up to 45 s for HQ's timers while
  the default per-test limit is 30 s, so a busy machine timed out. The file now allows 120 s per test.

## Notes from building part B

- xterm.js 6.0.0 and @xterm/addon-webgl 0.19.0 (MIT), pinned, in their own chunk (115 kB gzipped);
  first load unchanged (168 kB). The review moved from fitting the view to the session's fixed 200×50
  (ADR 0053 §3).
- The e2e daemon runs no agents, so the gallery shows a terminal fed with sample output: it proves
  xterm.js renders under the CSP with the nonce (ADR 0053 §3); the drawer's own e2e checks the "not run
  here" state. The store's subscription is unit-tested with a fake socket.

## Follow-ups

- Moving an agent to another account is not in the spec's screens; not built.
