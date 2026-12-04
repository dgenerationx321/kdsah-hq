# P3-04 Shell, Lobby, Home, HUD, hotkeys

Spec: full-project.md §1.4 (lobby: status, agents, cost, machine usage), §1.12 (emergency stop: one
button and hotkey, a project or all projects), §1.15 (HUD, screens, hotkeys, juice with restraint), §1.16
(event → UI < 100 ms), §2.3 (pause, resume, emergency stop); docs/plans/phase-3.md §2 (design system),
§2.6 (strings, keyboard, focus: hotkeys per WCAG 2.1.4), P3-04.
Branch: `feat/p3-shell` (part A), `feat/p3-hotkeys` (part B)
Status: In progress
Stopped at / next step: part A built (ADR 0049), in review; then part B (hotkeys, palette, emergency stop).

Two PRs, so each review stays readable:

- **A — shell:** routes, Lobby, project shell with the top HUD and navigation, Home dashboard, pause /
  resume buttons, the project status projection and the shared Lobby figures.
- **B — hotkeys:** the WCAG 2.1.4 hotkey ADR (§1.15 updated), the hotkey layer, the command palette
  (`/`), `Space` pause / resume, `Shift`+`Esc` emergency stop with its confirm dialog, the shortcut toggle.

## Design (ADR 0049 in A, ADR 0050 in B)

### Routes (A)

- A small history router (no dependency): `/` Lobby; `/p/:id` the office (the main screen, §1.15);
  `/p/:id/home` Home; `/p/:id/{inbox,prd,plan,team,prs,timeline,cost,settings}`. The daemon already
  serves the app on `/` and `/p/*` (ADR 0046). Links are real `<a href>`s (open in a new tab works; a
  new tab gets the token over the `BroadcastChannel`, ADR 0048).
- Screens built by later tasks (office P3-10/11, Inbox P3-05, PRD and Plan P3-06, Team P3-07, PRs and
  Timeline P3-08, Cost and Settings P3-09) render the shell with a plain "arrives in a later update"
  panel that points to Home; each task replaces its own panel. Until the office lands, `/p/:id` shows
  that panel with a one-click (and, in B, one-key) way to Home.
- An unknown project id shows "No project with this id" with a link to the Lobby.

### Data (A)

- **Project status projection** (`projectStatus`, core): `project.paused` / `project.resumed` give
  `{ status, reason?, since }` under `current` (no row = active). In the snapshot and the browser view
  like every projection, so the HUD and the Lobby show "Paused (budget)" live, with the reason, from the
  same stream; the registry row stays the daemon's own record (they change together in `setStatus`).
- **Lobby figures in core** (`lobbySummary(state, now)`, pure): agents working (the daemon's
  `runningAgentIds` rule, moved to core as `runningAgents`), agents in the team, needs-you (open Inbox
  items), cost today (UTC day, API-billed), milestones done / total. The daemon's `GET /api/projects`
  uses it, and so do the browser's Lobby and HUD — one rule, no drift.
- The Lobby keeps every listed project's stream open (snapshot + socket each, ADR 0048) so its lines are
  live; the list itself reloads when the window regains focus and after a pause / resume. The machine
  meter comes from the `limits` message (and `GET /api/limits` at boot).
- Pause / resume call `POST /api/projects/:id/pause|resume`; the projection event updates the page. A
  refused resume (spent budget) shows the daemon's message and fix next to the button.

### Lobby (A)

- HUD panel header: the HQ name, the machine meter (agents running of the machine maximum), total
  needs-you.
- One line per project (data panel, not identical cards): name, status badge (live / paused with the
  reason), needs-you (accent, only when > 0), agents working of the team, cost today, milestone meter,
  pause or resume button, open (the whole name is the link).
- Empty: "No projects yet. Run npx kdsah-hq in a project folder to add one."

### Shell and HUD (A)

- **Top HUD** (pixel-notched HUD panel, §2 of the phase plan): Lobby link, project name and status;
  milestone progress (meter, "2 of 4"); agents working ("3 working of 5"); cost today ("$4.20"; the
  budget meter turns danger at the 80 % warning when a daily budget is set); "Needs you" counter (accent
  badge with the `!` glyph, links to the Inbox); pause / resume; connection state.
- **Navigation:** a left rail on wide screens, a scrolling strip under the HUD on narrow ones (no
  horizontal page scroll at 360 px); the Inbox entry carries the needs-you count; `aria-current="page"`
  on the active screen.

### Home (A)

- **Now:** each working agent (role and number, its task title and status glyph); when nothing runs,
  why (paused with the reason, rate-limit wait, or no tasks yet).
- **Waiting for you:** open Inbox items, newest first (kind and title), each linking to the Inbox.
- **Recent merges:** the last five merged PRs (title, number, when).
- Plain data panels (data screens stay readable, §1.15); numbers in mono.

### Hotkeys and palette (B, ADR 0050, §1.15 updated)

- WCAG 2.1.4: character keys (`1`–`9`, `N`, `/`) never fire while focus is in an input, textarea,
  select or editable element, nor with Ctrl / Alt / Meta held, and the whole set can be turned off (a
  browser preference next to theme and language; Settings shows it in P3-09). `Tab` switches office ↔
  dashboard and `Space` pauses / resumes only when focus is on the page body (or, later, the office
  canvas); elsewhere they keep their browser meaning. `Shift`+`Esc` works everywhere except inside an
  open dialog. Every hotkey has a visible button with its key cap.
- `1`–`9`: select the nth agent of the team (hire time, then id — the keys Home shows beside each agent); Home marks it and P3-07's drawer opens it.
  `N`: the Inbox. `/`: the command palette.
- Palette: a dialog with a combobox (ARIA 1.2 pattern) over commands — go to each screen, open a
  project, pause / resume, emergency stop, select an agent, theme, language; arrows, Enter, Esc.
- Emergency stop: the dialog names what stops (the project and its running agents by role and number,
  or every project with counts), scope "this project" / "every project" inside a project (every project
  in the Lobby), confirm with a danger button; the result names projects where an agent could not be
  stopped.

## Tests

- Core: `projectStatus` (paused with reason, resumed, replay parity through the engine and the view);
  `lobbySummary` (working rule, needs-you, UTC day cost, milestones).
- Daemon: snapshot carries `projectStatus`; `GET /api/projects` lobby unchanged in shape.
- UI unit: router matching (`/p/:id/:screen`, unknown screens, encoded ids); Home and HUD selectors.
- E2E (A): the Lobby lists the project live; open it → HUD and navigation; every nav entry lands on its
  route; pause shows "Paused" in the HUD and the Lobby without a reload, resume clears it; screenshots of
  the Lobby, Home and a later-screen panel, light and dark, English and Hindi; no CSP violation.
- E2E (B): hotkeys on the body work, inside an input they do not; the toggle turns them off; `/` opens
  the palette and Enter navigates; `Space` pauses; `Shift`+`Esc` → dialog names the project → confirm →
  "Paused (emergency stop)".

## Dependencies

None new.

## Follow-ups

- Daemon error messages (e.g. a resume refused for a spent budget) reach the page in English; a mapping
  of known error codes to Hindi and English strings belongs with the screens that show most of them
  (Inbox, Settings: P3-05, P3-09).
