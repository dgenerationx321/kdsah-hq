# ADR 0076: The top bar on every screen; the office gets the whole stage (redesign R2)

Date: 2026-12-09 · Status: Accepted (the user's redesign, docs/plans/p4-redesign.md) · Amends ADR 0061
(the HUD floating over the office canvas)

## Context

The user asked for the HQ redesigned like their reference dashboard, on our design system: a top bar, the
office large, a right panel and bottom cards.

Until now:

- the HUD sat above the screens on every screen except the office;
- on the office it floated over the canvas (ADR 0061), with the canvas inset under it;
- the shell was capped at `max-w-7xl`.

## Decision

1. **The HUD becomes the top bar** (`shell/Hud.tsx`). The project name is the page's h1, with the project menu's button beside it. It is rendered by `ProjectShell` on every project
   screen, the office included, above the screen rail and the screen.
   - One bar holds the Lobby link and the project's name, which opens the project menu, the run state and
     Live, the commands (pause all, commands, emergency stop) and the figures (milestone, agents, cost
     today, Needs you with a bell).
   - The same test ids and accessible names stay (`run-state`, `hud-needs-you`, "Project status").
2. **The project menu** (`shell/ProjectSwitcher.tsx`, a Radix menu) lists every project and the Lobby.
   - Choosing another project opens it on the same screen.
   - Keyboard: Enter opens it, the arrows move, Enter chooses, Escape closes.
   - It loads lazily (the name shows at once), so the first load stays in budget: 172.4 kB of 180 kB
     gzipped (§1.16).
3. **The office loses its floating HUD and its inset.** The canvas fills the height below the bar
   (`max(28rem, 100vh − 15rem)`). The shell widens to 1680 px.
4. While the office loads, the dashboard still paints first (§1.16), under the same top bar.

## Consequences

- The office has the full stage for the larger art (R1, R3).
- The bar never covers agents.
- One header serves every screen.
- The right panel and bottom cards (R5, R6) are planned around this layout.
