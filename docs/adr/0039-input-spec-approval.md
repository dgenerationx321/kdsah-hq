# ADR 0039: Input ingest, the lead's start and the spec (approval 1)

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-06); OQ-18, OQ-19 (answered)

## Context

§1.9: at project creation only the lead starts; it reads the user's documents, writes the spec with
clarifying questions, and the user approves it (approval 1) before the plan. P2-06 adds the upload. The
user accepted (2026-12-03) the suggested defaults of OQ-18 (the documents and the spec reach `docs/prd/`
through the lead's first PR; HQ never writes tracked files, ADR 0014) and OQ-19 (a lead-only
`submit_spec { markdown, questions[] }`). ADR 0038 adds a task list for an existing project as input.

## Decision

1. **Upload:** `POST /api/projects/:id/prd { documents: [{ name, kind: markdown | paste | pdf, content }] }`
   (up to 10 documents; a PDF as base64, ~10 MB). HQ stores each under the project in its home
   (`input/NN-<name>.md`, numbered after those already there; a PDF also keeps the original) and records
   `prd.ingested { source, path, sha256 }`. A PDF's text comes from PDF.js (`pdfjs-dist` 6.5.438,
   Apache-2.0, pinned; its optional MIT canvas package is never used for text); a PDF without text is
   refused with a plain reason, as is one over 500 pages or 2 million characters of text (the daemon
   parses on its own thread). Every document is checked before any is written, and the writes run without
   a pause, so a refused upload leaves nothing behind and two uploads never share a number. An upload is
   refused while a spec waits for the user (send it back first; OQ-25) and once the spec is approved
   (later scope changes go through the Inbox).
2. **The lead's start:** the next scheduler pass hires the lead when the project has an input and no
   lead (`reconcileTeam`, ADR 0037 — same sandbox mode, names and back-off), on the CLI of the first
   connected AI account (Claude Code when none), and starts it with a fixed first prompt: read
   `.hq-input/` and the repository, write the spec, send it with `submit_spec`. A lead restarted later is
   told what fits the spec's state (write it, wait for the decision, or carry on). A running lead's
   copy of the input is refreshed at once when new input arrives, with a message naming it.
3. **Reading the input:** HQ's home is outside every agent's file scope, so each workspace gets a copy
   of the project's input and specs in `.hq-input/` when the agent starts, listed in `.git/info/exclude`.
   A dev task in the first milestone copies them into `docs/prd/` (the lead's skills say so), so they
   reach the default branch only through a merge the user approves (OQ-18).
4. **`submit_spec`** (lead only): `{ markdown (≤ 200 000 characters), questions: [{ id: Q<n>, question,
suggestedDefault }] (≤ 30) }`. HQ stores `input/spec-<version>.md`, records `spec.submitted { version,
path, sha256, actionId, questions }` and opens the `spec` item (its body lists the questions and the
   start of the spec, each question shortened and the body within its 10 000-character limit; the full
   text is `GET /api/projects/:id/spec`). Refused before any input, while a
   spec waits, and once one is approved.
5. **Approval 1** (`POST /api/projects/:id/actions/:actionId`, passkey): `approve { answers: { Q1: "…" } }`
   — answers only to the spec's questions (checked before the passkey is spent); unanswered questions
   take their suggested default — records `action.resolved`, `spec.approved`, every answer in full in
   `input/answers-<version>.md` (refreshed into the lead's `.hq-input/`) and a decision message naming
   the approved spec, the answers file (answers in short) and the `docs/prd/` task; `deny { comment }` sends it back and the lead sends the next
   version. The lead is woken either way.
6. **Planning waits for approval 1:** with an input, `create_milestone`, `create_task`, `update_task` and
   `propose_team` are refused until the spec is approved. Projects without an input (tests, an existing
   team) plan as before.
7. **Reaching the lead:** after every decision the lead must act on (spec, team, escalation), HQ nudges a
   live idle lead, or starts a lead whose session is gone (active project, within the machine's free
   agents) with the prompt that fits where the project stands — so a lead that exited after sending its
   spec still plans once the spec is approved. Each scheduler pass also starts a lead that has unread
   messages and no session (at most every 2 minutes), so a nudge lost to an exiting CLI never leaves a
   decision unread.
8. **State:** a `spec` projection keeps the inputs and the spec's status, version, path and questions.

## Consequences

- The four approvals of §1.9 are all in place except the milestone review (P2-12).
- The user's documents never enter the repository without a merge they approve.

## Spec sections changed

§1.5 (`spec.submitted`, `spec` projection), §1.8 (`submit_spec`), §1.9 (input, lead start), §2.3
(`POST /prd`, `GET /spec`, spec decisions).
