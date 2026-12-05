# ADR 0061: The office as the main screen — loading, overlay labels, day / night, celebration, achievements, sounds

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-11 (docs/plans/p3-11-office-life.md)

## Context

phase-3.md P3-11: the office becomes the default view of a project, the dashboard paints first while the
office bundle loads, the HUD overlays the canvas, `1`–`9` select, day / night from local time, a short
celebration on milestone done, achievements (first PR merged, zero-failure milestone, 100 tasks —
derived from events, pure), optional sounds, all respecting reduced motion. The spec does not say what
a "zero-failure" milestone is, where achievements show, or what the overlay holds beyond the top HUD.

## Decision

1. **Default view.** A project opens on the Office (`/p/:id`, as the Lobby already links). Until the
   renderer is ready, the Office screen shows Home (the dashboard) with a "loading" line; the canvas is
   laid out but out of sight, then takes its place.
2. **The HUD and the canvas.** The top HUD (milestone progress, agents working, cost today, Needs you)
   stays the page's top bar on every screen, the office included, so it reads the same everywhere. On
   the canvas, an overlay shows the name of the agent under the pointer and of the selected agent, and
   when each paused agent is back ("back at 14:30", the lounge clock's reset). Labels are HTML over the
   canvas, positioned from the renderer.
3. **Selection.** `1`–`9`, a click, the Team screen and the palette select an agent (as before); the
   office marks it with a marigold ring at its feet and keeps its name over it.
4. **Day / night.** A navy shade over the room and the agents, from the local time: none by day, 0.4 at
   night (20:00–6:00), an hour of dusk and dawn in between; checked each minute and changed at once
   (never faded). Bubbles stay above it.
5. **Milestone done.** The director's `celebrate` cue (one more milestone completed): a short confetti
   burst over the whiteboard (1.6 s, the same burst every time), or a still star for a few seconds with
   reduced motion; screen readers hear "Milestone done.".
6. **Achievements** (`achievementsOf`, pure, from state): the first PR merged; a completed milestone
   none of whose tasks ever failed a round (`rounds` is 0 for every task in it); 100 tasks done. Earned
   ones show as badges beside the canvas; a newly earned one (`earned` cue) is announced.
7. **Sounds** (off by default, ADR 0056): two short WebAudio notes when something new waits for the
   user (the inbox dot turns on), three rising notes on a merge; never in a hidden tab or during a
   catch-up; nothing to load.

## Consequences

- The office package's `life` entry carries `nightShade` and `achievementsOf` too, so the Office screen
  needs no renderer code for them.
- A future change that floats the top HUD over the canvas only moves the shell's layout.
