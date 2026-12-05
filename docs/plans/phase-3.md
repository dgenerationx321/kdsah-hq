# Phase 3 — Experience (phase plan)

Spec: full-project.md §1.15, §1.16, §1.17, §1.18, §1.21 (Phase 3), §2.1 (office looks per agent state),
§2.3. Also used: §1.3 (engine/UI split), §1.9 (the four approvals), §1.13 (threat model), §1.20 (stack),
§3.4 (definition of done: UI items, performance budgets).
What exists: docs/plans/phase-0.md … phase-2.md. Phase 2 gate passed 2026-12-03 (docs/gates/phase-2.md).
The only page today is `/passkey` (ADR 0024); the daemon already serves most of the §2.3 API and the
WebSocket (ADR 0005, ADR 0012); §4 lists what is missing.

Status: In progress (autonomous mode; Phase 3 started by the user 2026-12-03)
Stopped at / next step: P3-14 gate — automated half in docs/gates/phase-3.md; waiting for the user (macOS run, usability tests, declaring the gate). P3-01 … P3-13 done.

---

## 1. Goal and gate

The user runs HQ from a browser: a lobby of projects, a living office, a plain dashboard one key away,
the Inbox where the four approvals happen with the passkey, a setup wizard for each OS, and Telegram
notifications on the phone. Every view reads the same event stream.

> **Gate:** performance budgets met with 20 simulated agents; the setup wizard works on macOS, Ubuntu
> and Windows (experimental) in Playwright runs; screenshots in every UI PR. First-time users finish
> setup on each OS without help in usability tests (§1.21).

Two halves, as before:

1. **Automated (CI + the macOS workflow):** Playwright runs the wizard on Ubuntu and Windows in CI and on
   macOS by hand (ADR 0013); a simulator drives 20 agents through a real daemon and the budgets of §1.16
   are measured and asserted (P3-14).
2. **With people:** usability sessions on each OS (runbook in the gate record), plus the real-agent
   Phase 2 run that waits for the Inbox (OQ-17) — offered to the user as soon as P3-05 is merged.

## 2. Design system (first, as the phase prompt asks)

Direction (§1.15): cozy tycoon sim for the office, RTS command HUD on top, plain readable data screens.
No purple-blue gradients, no glow or glassmorphism, no sparkle icons, no emoji in UI, no default shadcn
look, no identical rounded cards; hierarchy comes from type, spacing and one accent at a time.

**The living office is the main screen** (§1.15). Data screens are built first only because the office
consumes the same store (the phase prompt); once P3-11 lands, opening a project lands in the office and
`Tab` switches to the dashboard. The user asked (2026-12-03) that the result look exactly as designed:
modern and game-like, never generic.

**Design check in every UI PR:** light and dark screenshots in English and Hindi, plus a short checklist
against this section and §1.15 — palette and one accent, pixel headings, HUD feel (dense, sharp,
hotkeys shown), status with shape + label, nothing from the avoid list, motion within 150–250 ms and off
under reduced motion. The independent reviewer checks the screenshots against it.

### 2.1 Tokens

Three layers, all CSS custom properties generated from one typed source (`packages/ui/src/tokens.ts`):
primitives (raw palette) → semantic (`--bg`, `--surface`, `--text`, `--accent`, `--ok`, `--danger` …) →
component (`--hud-bg`, `--badge-ok-fg` …). Components use semantic or component tokens only (a lint rule
refuses raw hex outside `tokens.ts`). Tailwind's theme reads the same variables, so a class like
`bg-surface` follows the theme.

### 2.2 Palette

| Role              | Dark (default)                  | Light                     | Use                                             |
| ----------------- | ------------------------------- | ------------------------- | ----------------------------------------------- |
| Base              | ink navy `#0E1424`              | warm paper `#FBF7F0`      | page background                                 |
| Surface / raised  | `#151C30` / `#1D2742`           | `#FFFFFF` / `#F3ECE0`     | panels, drawers, HUD                            |
| Border            | `#2C3758`                       | `#D9CEBC`                 | dividers only (decorative)                      |
| Border (input)    | `#64709A`                       | `#857A68`                 | inputs, controls, focusable edges (≥ 3:1)       |
| Text / muted      | off-white `#F4EFE6` / `#B8B0A3` | ink `#141B2F` / `#585E6E` | body / secondary                                |
| Accent (marigold) | `#F2A53A`                       | `#9A5800`                 | the one call to action, focus ring, "Needs you" |
| Success (mint)    | `#5ED3A5`                       | `#1A7350`                 | passed, merged                                  |
| Danger (coral)    | `#F2735B`                       | `#B33A25`                 | failed, emergency stop                          |
| Info              | `#86B6E8`                       | `#2A5F95`                 | neutral notices                                 |

Every text/background pair and every UI-part pair (input borders, focus ring, status glyphs against each
background) is checked for WCAG AA (4.5:1 body, 3:1 large text and UI parts, WCAG 1.4.11) by a unit test
over the token table, in both themes; the reviewer's computed ratios for this table are all ≥ 4.5 for
text and ≥ 3.0 for input borders. Status is never colour alone: each state has a shape glyph
(drawn as SVG, not emoji) and a label — e.g. passed = filled square + "passed", failed = cross +
"failed", waiting = hollow circle + "waiting".

### 2.3 Type

- Pixel display face for headings: **Silkscreen**, used at its grid sizes (16, 24, 32 px), Latin only.
- UI sans: **Geist**. Numbers, code and terminals: **JetBrains Mono** (tabular figures for all numbers).
- Hindi: **Noto Sans Devanagari** for Hindi text and Hindi headings (no pixel Devanagari face exists).
- All fonts are self-hosted from the package (no CDN; `font-src 'self'`). Licences: all four are SIL
  OFL-1.1 — OQ-27 (answered: OFL allowed for font files only, listed in
  `THIRD_PARTY_NOTICES.md`).
- Scale (px): 12 · 14 (body) · 16 · 20 · 24 · 32; line height 1.5 for body, 1.2 for headings.

### 2.4 Space, shape, depth

4 px base: 4, 8, 12, 16, 24, 32, 48. Radius 2 px (inputs, badges) and 4 px (panels); no pill cards. HUD
panels get a hard 2 px offset shadow in the ink colour (a pixel-game panel, not a soft glow); data screens
use borders only.

### 2.5 Motion and sound

- Durations 150 / 200 / 250 ms; easing `cubic-bezier(0.2, 0, 0, 1)` in, `(0.3, 0, 1, 1)` out. Nothing
  loops on data screens.
- Reduced motion (the OS setting, or the in-app toggle): UI transitions become instant, and in the office
  agents move between places without walking animations, celebrations become a still badge, day/night
  switches without a fade.
- Sounds (Needs you, merge) are synthesised with WebAudio (no audio files), off by default, one toggle.

### 2.6 Strings, keyboard, focus

- English and Hindi dictionaries (`en.ts`, `hi.ts`) with the same typed keys (a missing Hindi key fails
  typecheck); JSX text literals are refused by lint; the language toggle persists per browser.
- Every action is reachable by keyboard; focus is always visible (2 px marigold ring with an ink outline,
  so it shows on both themes); the §1.15 hotkeys follow WCAG 2.1.4 (ADR in P3-04, §1.15 updated): `Tab` switches office ↔ dashboard
  and `Space` pauses / resumes only when focus is on the page body or the office canvas (on a control they
  keep their browser meaning); character-key shortcuts (`1`–`9`, `N`, `/`) never fire inside inputs and
  can be turned off in Settings; every hotkey also has a visible button.

## 3. Architecture decisions for the phase

| Decision                         | Choice (ADR in the task that builds it)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One event stream for every view  | The browser runs `core`'s projection engine (core is pure, so it bundles for the browser) over the snapshot, then applies WebSocket deltas; a Zustand store exposes projection slices with selectors. Office and dashboard read the same store. This changes the §2.2 rule "`ui` and `office` import only `shared` types": ADR in P3-03, full-project.md updated in the same PR.                                                                                       |
| Serving the UI                   | The daemon serves `packages/ui/dist` under the `public` route mode of ADR 0024 on `localhost` (WebAuthn needs it): host check, a CSP built from `default-src 'none'` with exact sources (script, style, font, img, `worker-src`, `connect-src` for the API and `ws:` to itself) stated in P3-02 and tested — Playwright fails on any CSP violation; hashed assets immutable, `index.html` `no-store`; the token arrives in the URL fragment.                           |
| The browser token after a reload | Kept in `sessionStorage` (this tab only, gone when the tab closes, useless after the daemon restarts); never in `localStorage`, cookies or the URL after the first load. Links (Telegram, a second tab) never carry the token: a tokenless page asks an open HQ tab for it over a same-origin `BroadcastChannel`; with no open tab (or after a daemon restart) it says "run `npx kdsah-hq`", which opens it with the token and lands on the linked item. ADR in P3-03. |
| Approvals                        | The Phase 1 passkey ceremony (ADR 0011) moves into the UI as one shared hook; `/passkey` stays as a redirect into the new Passkeys screen.                                                                                                                                                                                                                                                                                                                             |
| Office package                   | `packages/office` (PixiJS v8), lazy-loaded after the dashboard paints; sprites drawn procedurally into one atlas at start (no binary art, original style — §1.15 allows procedural); A\* in a Web Worker.                                                                                                                                                                                                                                                              |
| Packages added                   | `packages/ui`, `packages/office`, `packages/notify-telegram` (§1.20).                                                                                                                                                                                                                                                                                                                                                                                                  |
| Dependencies                     | §1.20's list (Vite, React, Tailwind, shadcn/ui copied in and restyled on Radix, Zustand, TanStack Virtual, React Flow, Recharts, PixiJS, xterm.js, Playwright) — each pinned, licence checked (MIT/Apache) in its task plan.                                                                                                                                                                                                                                           |

## 4. API gaps the screens need

§2.3 lists `PUT /api/projects/:id/settings` and `POST /api/projects/:id/agents/:agentId/stop`, not built
yet; the screens also need a few reads §2.3 does not list (each gets an ADR in P3-01 unless noted):

- `GET /api/projects/:id/settings` (read before edit) and the `settings.changed` event behind `PUT`
  (source of truth: OQ-28).
- **The full snapshot:** today it carries tasks, agents, PRs, actions, messages, access requests and
  grants; the UI also needs milestones, milestone reviews, spec, team proposals, plan draft and changes,
  priorities, gate runs, costs, sign-ins, watchdog and machines — every projection the UI reads, with
  token hashes and secrets stripped as `toView` does. WebSocket `events` get the same redaction (today
  `agent.hired` / `agent.state` carry `tokenHash` there).
- `GET /api/projects/:id/messages?agent=&thread=&before=&limit=` — delivered messages leave memory and
  snapshots (ADR 0008 promised this paged read with the UI's message feed).
- An approval's passkey for the audit view: `action.resolved` gets an optional `passkeyId` (the
  credential's id hash, shown with its label from `GET /api/passkeys`).
- `GET /api/projects/:id/events?before=&limit=` — older events for the Timeline (the snapshot carries
  projections, not history; 10,000 events must scroll smoothly).
- `GET /api/projects/:id/prs/:number/diff` — the merge item shows the diff the passkey approves (at the
  head it is bound to); built with P3-05 (ADR 0045 §8).
- The WebSocket `limits` message (§2.3), sent on change.
- The Lobby across projects: `GET /api/projects` carries each project's summary (status, agents working,
  needs-you count, cost today, machine usage); the Lobby refreshes it every 2 s while visible (the
  WebSocket is per project).
- The wizard's backend (P3-13): register a repo from the UI (§2.3 has `POST /api/projects` for the CLI),
  create a new repo, git credentials, offer branch protection, set the machine sandbox mode, confirm stack
  domains (OQ-20); Telegram pairing start / confirm comes with P3-12. Per §1.20 the wizard logic lives in
  `packages/cli` and the daemon mounts its routes.

## 5. Task list (one PR each, in order)

| #     | Branch                  | Title                                                                                       | Depends on |
| ----- | ----------------------- | ------------------------------------------------------------------------------------------- | ---------- |
| P3-01 | `feat/p3-contracts`     | Settings, agent stop, full snapshot, events / messages paging, `limits`, audit              | —          |
| P3-02 | `feat/p3-design-system` | `packages/ui` scaffold, tokens + contrast test, fonts, i18n, themes, served by the daemon   | —          |
| P3-03 | `feat/p3-data-layer`    | API + WebSocket client, core projections in the browser, store, reconnect, latency probe    | 01, 02     |
| P3-04 | `feat/p3-shell`         | Lobby, app shell, top HUD, Home, hotkeys, command palette, pause / emergency stop           | 03         |
| P3-05 | `feat/p3-inbox`         | Inbox: every item kind with the passkey, the merge diff (+ provider diff); Passkeys screen  | 04         |
| P3-06 | `feat/p3-prd-plan`      | PRD screen (upload, spec, answers, reviews); Plan (Kanban + dependency graph)               | 04         |
| P3-07 | `feat/p3-team`          | Team, agent drawer (live terminal, task, messages, cost, stop), sign-in queue, accounts     | 04         |
| P3-08 | `feat/p3-prs-timeline`  | PRs and gates; Timeline (virtualised, replay, audit filters, revert)                        | 04         |
| P3-09 | `feat/p3-cost-settings` | Cost (charts, budgets); Settings (budgets, limits, modes, network, notifications)           | 01, 04     |
| P3-10 | `feat/p3-office-engine` | `packages/office`: layout generator, procedural atlas, renderer budgets, A\* worker         | 03         |
| P3-11 | `feat/p3-office-life`   | Event → animation map, §2.1 looks, HUD, drawers, hotkeys, day/night, juice, reduced motion  | 10, 07     |
| P3-12 | `feat/p3-telegram`      | `packages/notify-telegram`: pairing, long polling, notifications with links, inline buttons | 07, 09     |
| P3-13 | `feat/p3-wizard`        | Setup wizard per OS (§1.17 steps + passkey) + its backend, Playwright on three OSes         | 05–09, 12  |
| P3-14 | `feat/p3-gate`          | 20-agent simulator, budgets in CI, gate record, usability runbook                           | all        |

Each task follows §3.2 with its own `docs/plans/p3-NN-<slug>.md` and the CLAUDE.md loop (PR → independent
review → three CI jobs green → merge). UI PRs attach Playwright screenshots (light and dark, English and
Hindi) as CI artifacts linked from the PR body.

---

### P3-01 Contracts

- `shared`: project settings schema (budgets, limits, mode, network preset and list) shared by
  `project.json` and the HTTP body; a `settings.changed` event (ADR) so the change is in the log and every
  client sees it. Source of truth and passkey rule per OQ-28 (answered: the suggested default): the
  committed `project.json` seeds the settings at registration; afterwards `PUT` appends `settings.changed`
  and never writes the repo file; a later change to the committed file is shown in Settings and applies
  only when the user accepts it; widening changes (Autopilot on or its limits up, budgets or limits up, a
  more open network preset, new domains) need the passkey, narrowing ones do not. Personal settings
  (Telegram toggles, quiet hours) live in `~/.kdsah-hq/settings.json`, never committed; language, theme,
  sounds, reduced motion and the shortcut toggle stay in the browser.
- `POST /api/projects/:id/agents/:agentId/stop` per OQ-30 (answered: the suggested default): the agent is
  removed from the team (§2.1 `stopped`), its task returns to `todo` with the branch kept (as for a lost
  agent), and the lead is told; to pause instead, the user pauses the project.
- The full snapshot, WebSocket redaction, events and messages paging, the audit's passkey id, the Lobby
  summary and WS `limits` (§4, ADR 0045). The PR diff is built with P3-05.

### P3-02 Design system and the UI package

- Vite + React + TypeScript strict, Tailwind reading the tokens; shadcn primitives copied in and restyled
  (no default look); Storybook is not added — a `/__gallery` route (a lazy chunk) shows every component
  in both themes and languages, and Playwright screenshots it.
- §2 in code: tokens + AA test, fonts, i18n with parity, theme (system / light / dark), reduced motion,
  focus ring, status glyphs.
- The daemon serves the build (§3); `kdsah-hq` opens `/` with the token fragment; bundle-size budget
  checked in CI (first load < 1.5 s needs the dashboard entry small; office split out).

### P3-03 Data layer

- Typed API client (zod-parsed responses, `HqError` shape shown in plain words with its fix).
- WebSocket client: subprotocol token, `resume-from` the snapshot's `lastEventId`, reconnect with backoff,
  a re-snapshot only when the daemon's `lastEventId` goes backwards (a new daemon or a reset) — otherwise
  the hub's replay fills any gap (§1.16: no full snapshots after the first); terminal subscriptions.
- `core` projection engine in the browser; a purity check keeps `core` browser-safe; store slices with
  selectors so a delta re-renders only what it touches. Event → UI latency measured in a dev probe
  (budget < 100 ms).

### P3-04 Shell, Lobby, Home, HUD

- Lobby: all projects with status, needs-you count, pause / resume, open. Shell with navigation to every
  screen; top HUD: milestone progress, agents working, cost today, "Needs you" counter.
- Home dashboard: what is happening now, what waits for the user, recent merges.
- Hotkeys (§1.15) and a command palette (`/`); `Space` pause / resume all; `Shift`+`Esc` emergency stop
  with a confirm dialog naming what stops.

### P3-05 Inbox and passkeys

- One list, newest first, filters; each kind has its own card: spec (full text, questions with answer
  fields), team + plan (agents, estimate, plan, edit / send back), merge (PR, checks and gate reports,
  the diff at the bound head; a revert's merge item shown as a revert, OQ-23), milestone review,
  question (`ask_user`), access, auth (sign-in needed), budget, escalation (three choices) — the nine
  `ActionKindSchema` kinds. Every decision goes through the passkey ceremony bound to its payload and
  head.
- Passkeys screen: list, add (needs an existing passkey's approval after the first, ADR 0011), the
  `/passkey` page redirects here.
- After merge: ask the user to schedule the real-agent Phase 2 run (OQ-17).

### P3-06 PRD and Plan

- PRD screen: upload (Markdown, PDF, paste, up to 10 documents; refusals shown in plain words, OQ-25),
  the inputs, the spec, the answers files, milestone reviews.
- Plan: Kanban by task state (§2.1, with blocked / cancelled / held) and a dependency graph (React Flow)
  with milestones, `needs` edges and locks; draft vs approved shown differently.

### P3-07 Team and the agent drawer

- Team screen: agents by role with state (§2.1), model tier, account, cost; hire state and sign-in queue.
- Agent drawer: live terminal (xterm.js, mounted only while visible, history then chunks — ADR 0012),
  task and handoff, messages, cost, stop agent (confirm).
- Accounts: connect (secret goes straight to the API, never kept in the UI), list, sign-in queue.

### P3-08 PRs and gates, Timeline

- PRs and gates: each PR with checks and gate rounds, reports, escalations, merge state, revert action.
- Timeline: every event in plain words, virtualised (10,000 smooth), filters by kind / agent / task, an
  audit view (who approved what, with which passkey), replay (projections rebuilt to a chosen event, read
  only).

### P3-09 Cost and Settings

- Cost: today, per milestone, per agent and model, budget bars (80 % warning, 100 % pause), estimate vs
  actual.
- Settings: budgets, limits, Copilot / Autopilot and its limits, network (preset, project list, grants,
  `request_access` history), notifications (Telegram toggles, quiet hours), sandbox mode (machine-wide,
  OQ-24), language, theme, sounds, reduced motion.

### P3-10 Office engine

- Layout generator: tile grid with the §1.15 rooms (war room, dev floor, chai lounge, user's desk, QA
  lab, Security room, Review desk, PR conveyor to `main`), sized by team size, deterministic per project.
- Procedural pixel sprites (agents per role with variants, furniture, parcels, whiteboard) into one atlas
  at start; static layers rendered once to a cached texture; culling, object pooling; 60 fps while
  something moves, ≤ 30 fps idle, nothing in a background tab; A\* on the grid in a Web Worker.

### P3-11 Office life

- The §1.15 event → animation table and the §2.1 state looks, driven by the store; click an agent →
  the same drawer as the Team screen; `1`–`9` select; the HUD overlays the canvas.
- From here the office is the default view of a project; the dashboard paints first while the office
  bundle loads, and `Tab` switches between them.
- Day/night from local time, short celebration on milestone done, achievements (first PR merged,
  zero-failure milestone, 100 tasks — derived from events, pure), optional sounds; all of it respects
  reduced motion.

### P3-12 Telegram

- `packages/notify-telegram` behind the `Notifier` seam. The bot token goes only through
  `POST /api/accounts` (kind `telegram:bot_token`) into SecretStore — never in the settings body, an event
  or a log. The Bot API puts the token in the URL path, so every error and log line from it is redacted
  (tested). Pairing with a one-time code (kept out of events and logs); afterwards updates from any other
  chat are dropped before parsing; long polling (no public URL).
- Sends the §1.18 list, each Needs you message with a link to the item in the local UI (no token in the
  link; §3 hand-off); inline buttons only for pause / resume and emergency stop — never an approval.
  Per-event toggles, quiet hours.
- Tests against a fake Bot API server; a real bot only with the user.

### P3-13 Setup wizard

- The §1.17 steps, showing only the detected OS's commands, a green tick per verified step and one plain
  sentence per tool: machine check, prerequisites (`/api/setup/checks`), sandbox mode (writes the machine
  setting, OQ-24), repo (register, git credentials, offer branch protection), AI accounts, **passkey**
  (agents start only after one exists, ADR 0011 — the step is added per OQ-29, answered: the suggested
  default, §1.17 updated), optional Telegram pairing, PRD upload, test run (the lead adds one line to the
  README through a PR — ADR for how HQ seeds that single task).
- Confirms detected stack domains before they widen the network list (OQ-20).
- Playwright runs the wizard on each native runner (Ubuntu and Windows in CI, macOS by hand) with the real
  OS detection and prerequisite checks; only accounts, the network and the test run are faked.

### P3-14 Gate

- Simulator: built only from the test-only agent and provider kinds (ADR 0001) in the daemon's
  `testing` entry, never reachable in a production start; it drives 20 fake agents through the whole
  lifecycle at a steady event rate (no AI, no network).
- Budgets asserted in Playwright (Chromium): first load, event → UI latency, tab memory, timeline with
  10,000 events, office frame time with 20 agents; daemon idle CPU measured. CI GPUs are software (frame
  rate there is a frame-time budget); a real-GPU fps check runs on the macOS workflow and by hand.
- `docs/gates/phase-3.md`: evidence table, usability-test runbook for each OS.

## 6. Risks

| Risk                                                 | Mitigation                                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| UI grows into one large package that is slow to load | Lazy routes, office split out, bundle budget in CI from P3-02                              |
| Browser projections drift from the daemon's          | Same `core` code; a test replays a recorded log in both and compares the projections       |
| WebGL in CI is software-only                         | Frame-time budget in CI, real fps on the macOS workflow and by hand                        |
| Hindi strings lag behind English                     | Typed parity: a missing key fails typecheck                                                |
| Telegram used to approve                             | No approval endpoint accepts its calls; buttons limited to pause / resume / emergency stop |
