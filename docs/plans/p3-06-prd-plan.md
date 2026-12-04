# P3-06 PRD and Plan screens

Spec: full-project.md §1.8 (the lead's input and spec), §1.9 (approval 1, the plan and its changes),
§1.12 (scheduling: needs, shared-file locks, milestones in order), §1.15 (screens), §2.1 (task
states), §2.3 (prd, spec and review routes); ADR 0023 (locks), ADR 0025 (draft plan), ADR 0027
(priorities), ADR 0036 (plan changes held), ADR 0039 (input and spec, OQ-25), ADR 0040 (milestone
reviews), ADR 0042 (revert hold); docs/plans/phase-3.md P3-06.
Branch: `feat/p3-prd-plan` (part A), `feat/p3-plan` (part B)
Status: In progress
Stopped at / next step: part A merged (PR #73); part B in review (PR open).

Two PRs:

- **A — PRD:** upload documents (Markdown, PDF, pasted text; up to 10 per upload; refusals in plain
  words, OQ-25), the inputs, the current spec with its questions and status, the answers file once the
  spec is approved, and milestone reviews.
- **B — Plan:** a Kanban by task state and a dependency graph (React Flow), with why each waiting task
  waits, the draft plan shown apart from the approved one.

## Design (ADR 0052 in A for the reads, in B for "why a task waits")

### PRD (A)

- `/p/:id/prd`, three panels:
  - **Add documents:** files (`.md`, `.markdown`, `.txt`, `.pdf`, read in the browser: text as text,
    PDF as base64) and a "paste text" field with a name; a list of what will be sent (name, kind, size),
    each removable; at most 10, about 10 MB in all (the route's limits, checked before sending too).
    "Send to the lead" posts `POST /api/projects/:id/prd`. While a spec waits (OQ-25) or once it is
    approved, the panel says why uploading is closed and what to do instead, before any upload is tried;
    the daemon's refusal is shown the same way if it still happens.
  - **The spec:** status (none yet, waiting for you, sent back, approved) and version; the text in full
    (`GET /spec`), the questions with their suggested defaults; when it waits, a link to its Inbox item.
    The inputs the lead works from (name, kind) are listed here.
  - **Answers:** for an approved spec with questions, the answers file in full. The spec read gains
    `answers` (the stored file) — a small daemon change (ADR 0052).
  - **Milestone reviews:** each milestone with its review status and version; opening one reads the
    review in full (existing route); a waiting one links to its Inbox item.
- Uploads are never kept in the browser beyond the form (no storage).

### Plan (B)

- `/p/:id/plan`, a switch between **Board** and **Graph** (remembered per browser), and the draft plan
  when one exists:
  - **Board:** columns by state (§2.1): To do, Assigned, In progress, Checks, Gates, Ready to merge, Done,
    plus Blocked, Cancelled and Reverted when they hold tasks. Each card: id, title, role, size,
    assignee, PR, and for a waiting `todo` task why it waits. Virtualised only if needed (P3-14 measures).
  - **Why a task waits** (`core/scheduler`, pure, the scheduler's own rules): needs not done (which),
    a shared-file lock (held by which task), a pending plan change (ADR 0036), a revert PR still to merge
    (ADR 0042), a later milestone, or ready (it starts when an agent and a slot are free).
  - **Graph:** React Flow (`@xyflow/react` 12.12.1, MIT; its d3 dependencies are ISC), lazy-loaded so
    the first load does not grow. Milestones as columns in order, tasks laid out by depth of `needs`
    (a small layered layout, no layout library), `needs` as edges, a lock icon on tasks holding shared
    paths and a dashed edge from a lock holder to a task waiting on it. Keyboard: the graph is a
    supplement; every fact is also on the Board.
  - **Draft vs approved:** draft milestones and tasks (ADR 0025) are shown in their own section with a
    dashed outline and a "draft — not scheduled" label; pending changes to approved tasks are marked on
    their cards.

## Tests

- A: upload form (kinds, sizes, limits, base64 of a PDF) unit-tested; spec read with answers (daemon);
  e2e: upload a Markdown file and pasted text to a project with no spec, the refusal while a spec waits,
  the spec and answers shown, a milestone review opened; screenshots light / dark, English / Hindi.
- B: `waitReasons` unit tests against the scheduler's rules; layout unit tests; e2e: Board columns and
  reasons, Graph renders under the CSP; screenshots.

## Notes from building part B

- The screens past Home (Inbox, PRD, Plan, Passkeys) now load as their own chunks; the graph is a
  further chunk. First load: 164 kB gzipped (ADR 0052 §5).
- The e2e Inbox project gained two `todo` tasks so the board and graph show a need and a lock wait.

## Follow-ups

- Spec history (earlier versions) is not shown; the current one is.
- `agents/task-flow.test.ts` failed twice locally under full-suite load (different cases each time) and
  passed alone; CI has been green. Watch it; if it shows on CI, find the timing it depends on.
