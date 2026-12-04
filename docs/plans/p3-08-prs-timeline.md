# P3-08 PRs and gates, Timeline

Spec: full-project.md §1.9 (merge approval), §1.12 (checks, gates, rounds, escalation, revert), §1.13
(audit: who approved what), §1.15 (PRs and gates screen; Timeline with replay and audit), §1.16 (10,000
events scroll smoothly), §2.3 (events paging, revert); ADR 0029 (checks), ADR 0030 (gate runs), ADR
0033 / 0042 (revert), ADR 0041 (escalation), ADR 0045 (events paging, the audit's passkey id), ADR 0048
(projections in the browser); docs/plans/phase-3.md P3-08.
Branch: `feat/p3-prs` (part A), `feat/p3-timeline` (part B)
Status: In progress
Stopped at / next step: part A merged (PR #77); part B in review (PR open).

Two PRs:

- **A — PRs and gates:** every PR with its checks and gate rounds, reports and findings, escalations,
  merge state and the revert action.
- **B — Timeline:** every event in plain words, virtualised, filters by kind / agent / task, the audit
  view, and replay (projections rebuilt to a chosen event, read-only).

## Design (ADR 0054 in B)

### PRs and gates (A)

- `/p/:id/prs`: PRs newest first, filters open / merged / closed. Each row: number, title, task, author,
  state (shape + label), the head HQ checked vs the newest head; opening it shows every gate's runs by
  round (checks first), each report's findings, the open Inbox item for it (merge or escalation) as a
  link, and for a revert PR that it is one.
- **Revert** (§1.12, ADR 0033): on a merged PR whose task is `done`, "Revert this task" with a
  confirmation that says what happens (a revert PR opens; the task goes back to To do and waits until
  the revert PR is merged, OQ-23); `POST /api/projects/:id/tasks/:taskId/revert` (no passkey: it opens a
  PR and merges nothing — merging it is approval 3).

### Timeline (B)

- `/p/:id/timeline`: events newest first from `GET /events` (pages of 200, more loaded as the list
  scrolls), virtualised with `@tanstack/react-virtual` 3.14.26 (MIT, pinned; §1.20 lists TanStack
  Virtual). Each event in plain words (a pure `describeEvent`, unit-tested over every event type, Hindi
  and English), with time, actor and links (task, PR, agent).
- Live: new events from the stream appear at the top.
- Filters: kind (groups of event types: tasks, PRs and gates, team, approvals, messages, cost, system),
  agent, task — applied to what is loaded, loading further pages until the view fills.
- **Audit view** (§1.13, ADR 0045): approvals (`approval.confirmed` with the passkey's label from `GET
/api/passkeys`), access grants and revokes, credentials issued, merges, reverts, emergency stops,
  settings changes.
- **Replay:** pick an event → the page loads every event up to it and rebuilds the projections with
  core's view (ADR 0048), read-only: a summary at that moment (tasks by state, agents, PRs, milestones,
  open Inbox items) with a slider to step event by event. Nothing is sent to the daemon.

## Tests

- A: PR list model (filters, newest first, open item lookup); e2e on seeded PRs: gates by round,
  findings, revert confirm (the e2e daemon runs no agents: HQ refuses plainly); screenshots.
- B: `describeEvent` for every event type; filters; replay rebuild (unit, core view); e2e: 10,000
  seeded events scroll (rows rendered stay bounded), filters, audit with the passkey label, replay to an
  earlier event; screenshots.

## Notes from building part B

- Event sentences live in the shared dictionaries, so the first load grows to about 171 kB gzipped
  (budget 180 kB); P3-14 decides whether dictionaries load per screen.
- The e2e daemon gains `e2e-log`, a project with 10,000 events.
