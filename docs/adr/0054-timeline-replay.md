# ADR 0054: The Timeline — events in words, the audit, replay in the browser

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-08 (docs/plans/p3-08-prs-timeline.md)

## Context

§1.15 gives the Timeline replay and an audit, and §1.16 says 10,000 events scroll smoothly. ADR 0045
added `GET /api/projects/:id/events` (newest first, paged) and records which passkey confirmed each
decision (`approval.confirmed.passkeyId`). Neither spec says how replay works, nor what the audit lists.

## Decision

1. **Events in words.** A pure `describeEvent` maps each event type to an `ev.<type>` sentence in Hindi
   and English, filled with the event's own values. Agents appear by name, task and agent states as their
   labels, numbers grouped. A unit test runs it over every event type's fixture, in both languages, and
   fails if a value is left unfilled. A type with no sentence reads "event <type>".
2. **The list.** Pages of 200 are read as the list scrolls, and the newest page is read again as the
   stream moves (at most once a second). Rows are virtualised with `@tanstack/react-virtual` 3.14.26
   (MIT, pinned; §1.20 lists TanStack Virtual). Filters work on what is loaded: kind (eight groups of
   event types), agent (the event's agent or actor) and task. More pages are read until the view fills.
3. **The audit** (§1.13, §1.19 "every permission grant, secret access request, merge and emergency
   stop") lists decisions and their passkey confirmations, with the passkey's name from `GET
/api/passkeys`. It also lists access requests, grants and revokes, credentials issued, merges,
   reverts, emergency stops and settings changes.
4. **Replay is read-only and runs in the page.** Choosing an event reads every event up to it and
   applies them in order to core's projections in the browser (ADR 0048), from an empty project. A
   slider then steps back event by event. It shows tasks by state, agents, PRs, milestones and open
   items. Nothing goes to the daemon, and the live view is untouched.

## Consequences

- A long log costs the replay one read of its events up to the chosen one (pages of 500). P3-14
  measures it with the 20-agent simulator.
- New event types need a sentence; the fixture test points at any that lack one.

## Spec sections changed

- None: §1.15 already names replay and the audit. This records how they work.
