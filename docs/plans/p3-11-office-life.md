# P3-11 Office life

Spec: full-project.md §1.15 (office: event → animation table, HUD, hotkeys, juice with restraint), §2.1
(agent states and their office looks), §1.16 (frame budget, reduced motion); ADR 0058, ADR 0059;
docs/plans/phase-3.md P3-11.
Branch: `feat/p3-office-life` (part A), `feat/p3-office-default` (part B)
Status: In progress
Stopped at / next step: part A merged (PR #84); part B (the main screen) in review.

Two PRs:

- **A — life:** the §1.15 event → animation table and the §2.1 looks, driven by the store through a pure
  director; a click on an agent opens the drawer.
- **B — the main screen:** the office is the default view of a project (the dashboard paints first while
  the office loads; `Tab` switches), the HUD over the canvas, day / night from local time, the short
  celebration on milestone done, achievements (first PR merged, zero-failure milestone, 100 tasks —
  pure, from events), optional sounds; all of it respects reduced motion.

## Design (A, ADR 0060)

- `packages/office/src/life/director.ts` (pure, export `@kdsah-hq/office/life`):
  - `sceneOf(input)`: each agent's place (desk, chai lounge, pacing, away), pose (typing, idle,
    standing) and bubble (alert, key, clock) per §2.1, an open Inbox item putting the red "!" over its
    agent; each open PR's parcel (at its author's desk, the belt's start, a gate, ready) and the gate
    lamps (amber running, green passed, red failed, newest round, reset runs ignored); the inbox dot; the
    hot cost meter (a budget at 80 %); the whiteboard ticks (milestones done).
  - `cuesBetween(before, after)`: PRD ingested → the lead and the PM meet at the whiteboard; hired →
    walks in through the front door; stopped → walks out; task assigned → the lead walks to the dev's
    desk with a bubble; gate failed or changes asked → the parcel flies back to its author; merged → it
    leaves along the belt to `main`. The first look plays none.
- `packages/office/src/render/life.ts` plays it: walking (or placing, with reduced motion), typing and
  pacing loops (none with reduced motion), bubbles that follow their agents, monitors on only where
  someone types, a turned chair at an offline agent's empty desk, parcels rolling / flying / leaving,
  lamp, tick, dot and hot-meter overlays. A stopped agent walks to the front door before it goes.
- The Office screen builds the director's input from the store (budget level from the Cost screen's
  `budgets`), applies the scene and the cues on every change, and opens the agent drawer on a click.

## Tests (A)

- `life/director.test.ts`: every §2.1 look, the alert over an agent with an Inbox item, hiring order,
  ticks and the hot meter, parcels through each stage, lamps per round and reset, every cue, no cues on
  the first look.
- `tests/e2e/office.e2e.ts`: the demo office shows two alerts, the inbox dot and one tick; a click on
  an agent opens its drawer.

## Design (B, ADR 0061)

- The Office screen shows Home while the renderer loads, then the canvas (the dashboard paints first).
- Overlay labels over the canvas: the agent under the pointer, the selected agent, each paused agent's
  "back at" time; the selected agent gets a ring at its feet (`select`).
- Day / night: `nightShade(hour, minute)` (pure) → a navy shade, changed at once each minute.
- `celebrate` cue → confetti over the whiteboard, or a still star with reduced motion; announced.
- `achievementsOf` (pure): first PR merged, a clean milestone (no task ever failed a round), 100 tasks
  done; badges beside the canvas; `earned` cue announced.
- Sounds (WebAudio, off by default): Needs you (the inbox dot turns on) and merges.

## Tests (B)

- Unit: `director.test.ts` (celebrate and earned cues, each achievement), `plan.test.ts` (night shade).
- e2e: Home shows while the renderer chunk is held back, then the office; hover and selected labels;
  `2` selects Kabir (ring and label after the drawer closes); the first-merge badge; night at 23:30.
