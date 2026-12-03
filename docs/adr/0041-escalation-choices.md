# ADR 0041: What the user can do with an escalation item

Date: 2026-12-03 · Status: Accepted · OQ-22 (answered: the suggested default)

## Context

ADR 0030 opens an `escalation` item when a PR keeps failing a gate after the lead was told, and left its
choices to OQ-22. The user accepted the suggested default: send back with a note (rounds for that gate
start again), merge anyway (opens the merge item, recorded as overriding the gate), abandon the task
(cancelled, branch kept).

## Decision

1. **Decision shape:** `POST /api/projects/:id/actions/:actionId` with `decision: answer` and
   `{ choice: send_back, note } | { choice: merge_anyway } | { choice: abandon, note? }` (passkey, as every
   approval; checked before the passkey is spent, including that the task is still open).
2. **Send back** passes the note on and resets the rounds; it does not move the task (the author is
   already working on it, or its newest push is in the pipeline). It records `gate.reset { prNumber, gate }` — the PR's failed runs of that gate are marked
   `reset` and no longer count — and sends the note to the author and the lead. The rounds start again:
   the lead is told one round past the limit and a new escalation item may open one round later.
3. **Merge anyway** overrides the escalated gate only, never HQ's checks or another gate: it is refused
   (before and again after the passkey) unless the PR's newest push passed the checks (`checkedSha` is
   the head and the last checks run passed), no other gate failed on that head, and the task is
   `in_progress`, `gates` or `ready_to_merge`. It then moves the task to `ready_to_merge` through the
   legal steps (§2.1), resets the gate's rounds (so a denied merge followed by new failures is
   escalated again at the usual limits), ends the PR's open review runs (`gate.cancelled`; their gate
   agents are told) and opens its merge item; the user still merges with approval 3, and a merge never
   happens at a head the checks did not run on. The resolved item (payload `merge_anyway`) records the
   override; the author and the lead are told to stop.
4. **Abandon:** `task.status → cancelled` with the reason; the branch and PR stay; open review runs end
   and an open merge item is withdrawn. The author and the lead are told.
5. **One open item per task and gate**; both decisions that keep the task alive reset the rounds, so the
   next item opens only after a new run of failures. `gateRuns` goes to version 2 (`reset`, and a
   `cancelled` status). The task's round number (`task.rounds`, shown in gate requests) keeps counting
   up across resets; only the escalation counting starts again.

## Consequences

- The escalation loop always ends with a user decision; nothing stays stuck in gates.

## Spec sections changed

§1.5 (`gate.reset`, `gate.cancelled`), §2.5 (escalation choices).
