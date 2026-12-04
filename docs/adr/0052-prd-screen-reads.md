# ADR 0052: The PRD screen's reads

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

## Consequences

- The user sees every answer in full beside the approved spec, exactly what the lead was given.

## Spec sections changed

- §2.3: the spec read notes the answers file.
