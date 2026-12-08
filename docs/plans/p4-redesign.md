# Office redesign: the HQ like the user's reference, on our design system (before P4-01)

Status: Done (PRs #110 to #116, merged 2026-12-09) · Branch per part (`feat/redesign-<part>`)

## Why

On 2026-12-08 the user showed a reference image of a virtual office dashboard. It is AI-made and purple.
They asked for the same layout and feel on our design system, and decided to do it **before** the npm
release (P4-01).

What they asked for:

- A top bar, the office large, a right panel and bottom cards.
- Labelled rooms, and name tags over agents.
- Detailed avatars, bigger pixel people, with laptops and monitors on the desks.
- Full interactivity: for example, an agent stands up and waves when a PR waits for the user.

Every element must be functional.

## Rules (unchanged)

- The design system stays: our tokens (ink navy, marigold accent, mint, coral, off-white), our fonts,
  light and dark, Hindi and English, keyboard access, reduced motion.
- Nothing from the reference that breaks it: no purple, no glow, no sparkle icons, no emoji, no robot
  mascot.
- Every element maps to real data or a real action. Decor-only rooms (game zone, pool table) and upsells
  ("Upgrade your HQ") are dropped. Things the product does not do ("Create task", "Start meeting") are
  not added: the lead plans the tasks.
- The art is original. It is drawn in code from our palette (no third-party art, no new dependency),
  never traced from the reference.
- §1.16 budgets hold with 20 agents. Name tags, labels and bubbles are drawn on the canvas, not as DOM
  nodes. `performance.e2e.ts` stays green.
- Status is never shown by colour alone: a shape and a label go with it.

## Parts (one PR each, in order)

| Part | Branch                       | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1   | `feat/redesign-avatars`      | New agent art at 32×48. Composed from parts: head, face, hair style, outfit in role colours, accessory. The look comes from the agent id, so the same agent always looks the same. Poses: stand and walk (4 directions), sit and type, stand up, wave, hand raised, celebrate, scratch head, sit with chai. New furniture: desk with laptop or two monitors (on, off, progress), chair, plants, shelves. A gallery section shows every pose and look, light and dark, with screenshots for the user's approval **before** it goes into the office.                                                                        |
| R2   | `feat/redesign-shell`        | A top bar: project switcher, screens, Live, the Needs you bell, pause, emergency stop. The office gets the full width. The left rail of screens stays, compact. Narrow windows keep working (no horizontal scroll).                                                                                                                                                                                                                                                                                                                                                                                                       |
| R3a  | `feat/redesign-office-art`   | The R1 art in the office at half scale; desks two tiles wide; furniture sorted among the people (ADR 0077).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R3b  | `feat/redesign-office`       | Room labels. Clicking a room opens its screen: war room → Plan, the gate rooms → PRs and gates, the user's desk → Inbox, the lounge → who waits and why. Agent name tags with a status shape and label. Hover shows the name, task and stage; click opens the drawer; double-click focuses the camera. Zoom and pan with a "fit" button. Keyboard: 1–9 select an agent, arrows pan.                                                                                                                                                                                                                                       |
| R4   | `feat/redesign-reactions`    | Event → animation, from real events (§1.15 table, extended). A merge item or question for the user: the agent stands and waves, with "!", until the Inbox is opened (ADR 0074). Working: types, and its monitor shows progress. Gate failed: scratches its head, and the parcel flies back. Merged: a short celebration and a whiteboard tick. Stuck: paces. Rate limit or pause: sits in the lounge with chai, and the clock shows the reset. Assigned: the lead walks to the desk with a bubble. Hired: walks in and sits. Bubbles carry the first line of real messages. Reduced motion: still poses with their icons. |
| R5   | `feat/redesign-side-panel`   | A right panel: team status (live, a row opens the drawer, hovering highlights the agent in the office); the lead's card (last message, where the spec and plan stand, a link to its Inbox item); quick actions (send PRD or notes, open Inbox, pause or resume, commands). It collapses on narrow windows.                                                                                                                                                                                                                                                                                                                |
| R6   | `feat/redesign-bottom-cards` | Bottom cards: the newest question for the user with an inline reply (the question item, approval rules unchanged); recent activity (the last events, then a link to the Timeline); active tasks (assignee, stage, a link to the Plan).                                                                                                                                                                                                                                                                                                                                                                                    |

Each part gets an ADR where it changes §1.15, its tests (unit for art and layout; e2e for interaction,
screenshots in light and dark and in Hindi and English, axe), and `performance.e2e.ts` must stay green.

## Stopped at / next step

All parts are merged:

- R1 (#110): the art;
- R2 (#111): the top bar;
- R3a (#112): the art in the office, with adaptive resolution;
- R3b (#113): labels, tags, hover and zoom;
- R4 (#114): reactions;
- R5 (#115): the right panel;
- R6 (#116): the cards under the office.

Next:

- the user tries it locally;
- the Phase 4 plan (npm release, P4-01) waits for the user's approval.
