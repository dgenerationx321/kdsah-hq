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
2. **Send back:** records `gate.reset { prNumber, gate }` — the PR's failed runs of that gate are marked
   `reset` and no longer count — and sends the note to the author and the lead. The rounds start again:
   the lead is told one round past the limit and a new escalation item may open one round later.
3. **Merge anyway:** moves the task to `ready_to_merge` through the legal steps (§2.1) and opens its
   merge item; the user still merges it with approval 3 at the PR's current head. The resolved item (its
   payload says `merge_anyway`) is the record of the override; the author and the lead are told to stop.
4. **Abandon:** `task.status → cancelled` with the reason; the branch and PR stay. The author and the lead
   are told.
5. **One open item per task and gate**, and none again for the same rounds once decided; after a
   send-back the next item can open when the new rounds pass the limit. `gateRuns` goes to version 2.

## Consequences

- The escalation loop always ends with a user decision; nothing stays stuck in gates.

## Spec sections changed

§1.5 (`gate.reset`), §1.9 / §2.5 (escalation choices).
