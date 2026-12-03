# ADR 0038: A task list for an existing project as the lead's input

Date: 2026-12-03 · Status: Accepted (user decision, 2026-12-03) · Phase plan: docs/plans/phase-2.md (P2-06)

## Context

§1.9 and ADR 0025 give the lead a PRD or a full design (HLD and LLD). The user decided (2026-12-03) that
HQ must also work on an existing project with a plain list of work: "this project already exists, here
are 10 tasks to do in it" — the lead plans them and its team builds them, as with a PRD.

## Decision

1. **A fourth input kind.** The lead classifies its input as PRD only · PRD + HLD · full HLD + LLD ·
   **task list for an existing project**. Inputs arrive the same way (Markdown, PDF or pasted text,
   P2-06); a task list is usually a numbered list, but any form the lead can read is accepted.
2. **The existing code is the source of truth for how the project is built.** With a task list the lead
   first reads the repository (structure, stack, conventions, tests, CI) and the knowledge HQ detected,
   and does not re-design what exists: it plans each item into the project as it is.
3. **The spec is a work brief.** It names each item of the list (`L1`, `L2`, … in the user's order),
   says what the lead understood it to mean, where in the code it lands, its risks, and the questions
   (each with a suggested default) — items that are unclear, overlap or contradict each other or the
   code. The user approves it as approval 1; the four approvals stay as they are.
4. **Traceability.** The lead may split an item into several tasks or merge small items, but every plan
   task names the list items it implements in `implements` (`L3`), and the brief says which items are
   left out and why (only when the user agreed, through a question). No item is dropped silently.
5. **Milestones** group the list the way the user can review it (for example by area or by priority);
   a short list may be one milestone.
6. **No new contract.** `implements` already carries what a task implements (design sections, ADR
   0025); it now also carries list items. The skills `lead-prd-analysis` and `lead-planning` describe
   the fourth kind.

## Consequences

- HQ is usable on any existing repository, not only on new products.
- The user can check that every item of their list is covered, task by task.

## Spec sections changed

§1.9 (input kinds), §2.4 (`implements`), §2.7 (lead skills).
