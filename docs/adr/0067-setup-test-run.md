# ADR 0067: The setup test run — the lead's one write

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-13 (docs/plans/p3-13-setup-wizard.md)

## Context

§1.17's last wizard step is a test run: "the lead adds one line to the README through a PR, proving the
whole loop". §1.10 and the lead's role file say the lead never writes code, and HQ enforces it
(`lead-no-write`, no task tools for the lead). OQ-32 (answered by the user): the lead, with a narrow
exception enforced in code; the test run comes before the PRD, can be skipped, and the user edits the
proposed line. Open technical points: how the task is seeded without a plan, how the lead is hired without
a PRD, and where the exception is enforced.

## Decision

1. **One task, not a plan.** `POST /api/projects/:id/setup/test-run { line }` (one plain line, ≤ 200)
   appends `task.created` with `origin: "setup-test-run"` — id `M0-T<n>` (a milestone number the plan never
   uses, no milestone row: no approval 4, nothing held), role `lead`, files `["README.md"]`, size S, the
   line in its body and acceptance — and a message to the lead. `task.created`'s role may be `lead` only
   with that origin (the tasks projection refuses any other lead task). One at a time; a new one may follow
   a finished one (`M0-T02`…).
2. **When.** Refused once the project has an input (the lead is then on the spec), before a passkey, before
   a sandbox mode, while paused, and when HQ runs no agents for the project (no GitHub or GitLab remote).
3. **Hiring and prompt.** The lead is wanted for an input _or_ an open test run, so it is hired without a
   PRD; while the test run is open it starts with a prompt to do it first.
4. **The exception, in code.** The lead may call `get_my_task` and `open_pr` (ADR 0066) — both act only
   on the caller's own task — and the PreToolUse guard lets the lead write only when its task is the test
   run, and then the usual file scope limits it to `README.md`. The scheduler assigns the task like any
   other (role `lead` matches only the lead).
5. **The loop as ever.** Branch, push, `open_pr`, HQ's checks; with no team yet there are no gate agents,
   so the PR goes to the ordinary merge item, which the user merges with the passkey (approval 3).
6. **In the wizard** the step sits before the PRD and is optional; it is ticked when the task is done (its
   PR merged), shows the PR and a link to the Inbox while it waits, and says when HQ runs no agents for the
   repository. `GET /api/setup/state` carries the newest test run. The task shows on the Plan like any
   task.

7. **Kept from being anything more** (review): the lead cannot draft milestone M0, change (`update_task`)
   or order (`set_priority`) the test-run task, and the tasks projection refuses `task.revised` on it;
   the task is never reverted (that would send the lead to add the line again; the user removes the line
   if they do not want it); its numbering uses the usual task numbers; the line refuses every control
   character and line or paragraph separator; the start needs an AI account too. While the test run is
   open the lead's start prompt puts it first, before the usual spec or summary prompt.
8. **Cancelling** (OQ-33, answered): `POST /api/projects/:id/setup/test-run/cancel`, no passkey — the task
   is cancelled, its open merge item closed (denied), the lead told to stop; its PR, if any, stays on the
   provider for the user to close. The wizard offers it while the test run runs.

The SQL mirror of the tasks table has no `origin` column: the engine state is the source; nothing queries
the mirror for it.

## Consequences

- The lead's role file and §1.10 keep "never writes code"; §1.8 lists the lead for `get_my_task` and
  `open_pr` for this task only.
- A scenario test runs the whole loop with a fake lead in a real process.
