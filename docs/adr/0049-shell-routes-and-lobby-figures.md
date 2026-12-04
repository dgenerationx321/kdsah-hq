# ADR 0049: Page routes, the project status projection, one rule for the Lobby figures

Date: 2026-12-04 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-04 (docs/plans/p3-04-shell.md)

## Context

§1.15 lists the screens (Lobby, Office, Home, PRD, Plan, Team, Inbox, PRs and gates, Timeline, Cost,
Settings) and a top HUD with milestone progress, agents working, cost today and a "Needs you" counter;
§1.4 has the Lobby show each project's status, agents, cost and the machine's usage. Three small gaps:

1. The page has no addresses for these screens.
2. A project's paused state lives in the registry row, and its reason (user, emergency stop, budget) only
   in the `project.paused` event. The browser's projections (ADR 0048) ignored both, so a pause from
   Telegram, the CLI or another tab could not show without a reload, and "paused because the budget is
   spent" could not be told apart from a user's pause.
3. The daemon computed the Lobby line (`GET /api/projects`, ADR 0045) with its own code; the browser's
   Lobby and HUD would need the same figures from its projections, a second rule that could drift.

## Decision

1. **Routes:** `/` the Lobby; `/p/:id` the project's office (the main screen); `/p/:id/<screen>` for
   `home`, `inbox`, `prd`, `plan`, `team`, `prs`, `timeline`, `cost`, `settings`. A small history router
   (no dependency) with real `<a href>` links, so a new tab, a copied link and Back work; a new tab gets
   the token from an open one (ADR 0048). Unknown screens, extra parts and broken encodings lead to a
   "nothing here" page; an id HQ does not have says so. Screens later Phase 3 tasks build show the shell
   with a panel pointing to Home until their task replaces it.
2. **`projectStatus` projection** (core, version 1): `project.paused` records the status `paused`,
   the reason and since when; `project.resumed` records `active` and since when; both under `current`,
   and no row means active since creation. It is in `HQ_PROJECTIONS`, so it is snapshotted, carried by
   `GET …/snapshot` (`projectStatus`, null when absent) and applied by the browser's view like every
   projection. The registry row stays the daemon's own record; `setStatus` changes both in one call.
3. **One rule for the Lobby figures:** `lobbySummary(state, now)` and `runningAgents(agents, tasks)`
   move to core (pure). The daemon's project list and machine count call them with its engine's state,
   the browser's Lobby and HUD with its view's — the same numbers everywhere. "Working" keeps the
   machine-limit meaning (a running state, or holding a task in progress, §1.4).
4. **Keeping streams open across screens:** the Lobby holds every listed project's stream (snapshot and
   socket, ADR 0048) so its lines are live. `hq.hold(id)` reference-counts holders and closes a stream 5 s
   after the last release, so going from the Lobby into a project (one screen releases, the next holds)
   reuses the open stream instead of taking a new snapshot. A project list reload on window focus picks
   up projects added from another terminal.

## Consequences

- A pause, resume, emergency stop or budget pause shows within one event in every open tab, with its
  reason.
- The Lobby opens one socket per project; with the per-machine limit on agents and a handful of projects
  this is small, and P3-14's simulator measures it with the other budgets. A project-list stream can
  replace it later without changing the screens (they read the same store).
- A new projection is replayed from the log on first start (no snapshot yet), as for every new
  projection.
