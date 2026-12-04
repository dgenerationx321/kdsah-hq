# ADR 0060: Office life — a pure director over the store, scenes and cues

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-11 (docs/plans/p3-11-office-life.md)

## Context

§1.15 gives the office an event → animation table and §2.1 an office look per agent state. ADR 0048 puts
core's projections in the browser, so the UI already holds the project's state. The spec does not say
whether the office reacts to raw events or to state, how a reload or a replay looks, or what "near the
budget" and "the parcel's position" mean in terms of state.

## Decision

1. **State, not events.** A pure director reads projection slices (agents, tasks, PRs, gate runs, Inbox
   items, milestones, the spec) and returns a **scene**: what the office shows now. One-off moments are
   **cues**, found by comparing the state before and after a change. Opening or reloading the office
   shows the scene as it is and plays no cues (nothing walks or rolls in on the first look), and so do a
   new snapshot (a resync) and a catch-up of more than 40 events after a reconnect: the office never
   replays history and always agrees with the dashboard.
2. **Looks (§2.1).** provisioning: at its desk, standing (a hired agent walks in first); signing in:
   standing at its desk with the key bubble; idle: at its desk, relaxed; working: typing, monitor on;
   needs input: typing with the red "!"; paused: in the chai lounge with the clock bubble (its reset
   time is shown by the HUD over the canvas, part B); stuck: pacing beside its desk with a "?" (with
   reduced motion it stands beside its desk with the "?"); offline: desk empty, chair turned; stopped:
   walks out through the front door (the office plays this itself when the agent leaves the team). An open Inbox item for an agent puts the red "!" over it, whatever its state.
3. **Parcels and gates (§1.15 PR opened / gate failed).** An open PR's parcel follows its task: checks →
   the belt's start; gates → at the first of the gates this team runs (one per gate role on the team, as
   core's pipeline) whose latest run at the PR's current head, in the newest round, has not passed (runs
   for older pushes, reset runs and cancelled runs do not count; a gate with no run yet waits, amber);
   ready to merge → past the Review gate; back in progress → on its author's desk; blocked → where it
   was before. A PR with no task (a revert PR) carries no parcel. A gate's lamp follows the newest
   parcel there: amber with three dots while checking, green with a check when passed, red with a cross
   when failed — a glyph as well as a colour (§1.15). Merged → the parcel rolls out to `main`.
4. **The rest of the table.** PRD ingested (more input documents) → the lead and the PM meet at the
   whiteboard; task assigned (todo → assigned) → the lead walks to the dev's desk with a speech bubble;
   needs the user → red "!" over the agent and the red dot on the user's inbox desk (any open Inbox item);
   budget near limit → the wall cost meter turns red (a daily or project budget at 80 %, as the Cost
   screen and the budget check count it); milestone done → a tick on the whiteboard (the celebration is
   part B); rate-limit pause → the lounge with the clock.
5. **Playback** (`render/life.ts`): agents walk to where the scene puts them (an agent with no path
   there is placed), cues move them for a few seconds and back, one after another when several come at
   once (the lead visits each dev it hands a task to); typing and pacing loop; bubbles follow their agents; parcels roll, fly back in an
   arc, or leave. Anything that moves raises the frame cap to 60 fps; idle stays at 30. With reduced
   motion everything is placed at once, with no loops.
6. **The drawer.** A click on an agent opens the same drawer as the Team screen (`openAgent`).

## Consequences

- The director is unit-tested without a browser; the renderer only plays scenes.
- Part B adds the HUD over the canvas, the default view, day / night, the celebration, achievements
  and sounds on top of the same scene.
