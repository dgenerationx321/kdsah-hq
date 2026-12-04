# ADR 0052: The PRD screen's reads; why a waiting task waits; screens as chunks

Date: 2026-12-04 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-06 (docs/plans/p3-06-prd-plan.md)

## Context

The PRD screen shows the lead's spec and, once the user approved it, the answers the lead works from
(ADR 0039 stores them in HQ's home as `answers-<version>.md`; a message carries at most 4000 characters,
so the file is the full record). `GET /api/projects/:id/spec` returned the spec but not the answers, and
the `actions` projection keeps no payloads.

## Decision

1. **The spec read carries the answers.** `GET /api/projects/:id/spec` adds `answers` (the stored file,
   as the lead reads it) when the current spec is approved and has questions. Nothing new is stored; an
   approved spec without questions has no answers file and no field.
2. **Uploads checked in the browser too.** The PRD screen applies the route's limits (10 documents, about
   10 MB in all, Markdown / plain text / PDF) before sending, and says why uploading is closed while a
   spec waits or once it is approved (OQ-25), before any upload is tried. The daemon stays the authority:
   its refusal is shown the same way.

3. **Why a waiting task waits** (P3-06 part B). `core/scheduler/waits.ts` (pure) gives each `todo` task
   the first reason the scheduler would stop at, in the scheduler's own order and with its own rules:
   a pending plan change (ADR 0036), a revert PR to merge (ADR 0042), an earlier open milestone (ADR
   0040), needs not done, a path held by another task (ADR 0023), or ready. The Plan board shows it on
   each card; the graph draws a dashed edge from a lock holder to the task it keeps waiting.
4. **The dependency graph** uses `@xyflow/react` 12.12.1 (MIT; d3 modules ISC and BSD-3-Clause), pinned,
   in its own lazy chunk. Its zoom controls are HQ's own buttons (translated); the graph is a supplement
   to the Board, which carries every fact for keyboard and screen-reader users.
5. **Screens past Home load as chunks** (Inbox, PRD, Plan, Passkeys): the first load stays within the
   §1.16 budget as screens are added (164 kB gzipped with all of them; budget 180 kB).

## Consequences

- The user sees every answer in full beside the approved spec, exactly what the lead was given.

## Spec sections changed

- §2.3: the spec read notes the answers file.
