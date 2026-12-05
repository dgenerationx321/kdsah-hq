# ADR 0061: The office as the main screen — loading, overlay labels, day / night, celebration, achievements, sounds

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-11 (docs/plans/p3-11-office-life.md)

## Context

phase-3.md P3-11: the office becomes the default view of a project, the dashboard paints first while the
office bundle loads, the HUD overlays the canvas, `1`–`9` select, day / night from local time, a short
celebration on milestone done, achievements (first PR merged, zero-failure milestone, 100 tasks —
derived from events, pure), optional sounds, all respecting reduced motion. The spec does not say what
a "zero-failure" milestone is, where achievements show, or what the overlay holds beyond the top HUD.

## Decision

1. **Default view.** A project opens on the Office (`/p/:id`, as the Lobby already links). While the
   Office screen's own chunk loads, and then until the renderer is ready, the HUD and Home (the
   dashboard) show with a "loading" line; the canvas is laid out out of the flow and out of sight, then
   takes its place (focus that was in that dashboard moves to the office).
2. **The HUD over the canvas** (phase-3.md P3-11). On the office screen the same HUD as on every other
   screen (milestone progress, agents working, cost today, Needs you, and its buttons) floats over the
   top of the canvas; the renderer fits the room below it (`setInset`). On every other screen it stays
   the page's top bar. Labels over the canvas name the agent under the pointer and the selected agent,
   and say when each paused agent is back ("back at 14:30", the lounge clock's reset). Only the canvas
   element itself counts as the office for `Space` / `Tab` (ADR 0050): the HUD's buttons keep their
   own meaning.
3. **Selection.** `1`–`9`, a click, the Team screen and the palette select an agent (as before); the
   office marks it with a marigold ring at its feet and keeps its name over it.
4. **Day / night.** A navy shade over the room and the agents, from the local time: none by day, 0.4 at
   night (20:00–6:00), an hour of dusk and dawn in between; checked each minute and changed at once
   (never faded). Bubbles stay above it.
5. **Milestone done.** The director's `celebrate` cue (one more milestone completed): a short confetti
   burst over the whiteboard (1.6 s, the same burst every time), or a still star for a few seconds with
   reduced motion; screen readers hear "Milestone done.".
6. **Achievements** (`achievementsOf`, pure, from state): the first PR merged; a completed milestone
   with no failure in any of its tasks — no failed check or gate run on any of their PRs (runs the user
   reset aside) and no task merged twice (a revert and redo; a task's `rounds` resets after a revert,
   so it is not used); 100 tasks done. Earned
   ones show as badges beside the canvas; a newly earned one (`earned` cue) is announced.
7. **Sounds** (off by default, ADR 0056): two short WebAudio notes when something new waits for the
   user (the inbox dot turns on), three rising notes on a merge; never in a hidden tab or during a
   catch-up; nothing to load. Audio is made ready on the user's first click or key press while sounds are
   on (browsers' autoplay rule) and a sound plays only once audio runs, so none pile up. They play while
   the office is open (the main screen); other screens stay quiet.

## Consequences

- The office package's `life` entry carries `nightShade` and `achievementsOf` too, so the Office screen
  needs no renderer code for them.
