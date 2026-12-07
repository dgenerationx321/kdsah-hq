# ADR 0071: The lead is Deepak; other agents' names vary per project

Date: 2026-12-08 · Status: Accepted (the user's choice) · Amends ADR 0037 (names HQ gives)

## Context

HQ named the lead "Leela" in every project and gave every other agent the first unused name of one fixed
list (Meera, Ravi, Asha, …), so every project's team had the same names in the same order. In the first
local run the user asked for a fixed, standard lead name, "Deepak", and for the other agents' names to
vary so the team does not feel scripted.

## Decision

1. `LEAD_NAME = "Deepak"` (id `deepak`) for every newly hired lead. A lead already hired keeps its name
   and id (agents are never renamed; events and branches refer to the id).
2. HQ's list stays the same minus "Leela" (the old lead name, so it never shows up on a developer); it
   never contained Deepak. Its order is per project:
   `namesFor(projectId)` shuffles it with a small PRNG seeded from the project id (FNV-1a → mulberry32,
   pure), so a project gets the same order on every hiring pass and different projects get different
   teams. Names the user gives in the team card still come first (ADR 0037).
3. A known exception: if "Deepak" is already taken in a project (the user gave that name to another
   agent), a newly hired lead takes the next free name, as any agent would; names never collide.
4. `reconcileTeam` takes the seed as `nameSeed`; without one (tests, old callers) the list's own order.

## Consequences

Teams differ between projects; within one project names are stable across restarts. Tests that relied
on the fixed order pass no seed or read names from the hire events.
