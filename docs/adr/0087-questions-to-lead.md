# ADR 0087: Teammates' questions go to the lead first (OQ-38)

Date: 2026-12-09 · Status: Accepted (the user's choice) · Amends §1.8 (`ask_user`)

## Context

Every agent's `ask_user` became an item in the user's Inbox. Many questions are already settled by the
spec, the plan or an earlier decision, and the lead knows those best. The user chose: questions go to
the lead first. The lead answers what it can and passes product decisions on to the user's Inbox, and
everything is logged.

## Decision

1. **Routing.** A teammate's `ask_user` (any role but the lead) becomes a `question` message to the
   lead in a new thread, prefixed with the asker's task id. The lead is woken, and the asker waits
   (`needs_input` with the new reason `ask_lead`). No Inbox item is created. The UI shows "Waiting for
   the lead" with no Needs you mark or alert, because there is nothing for the user to do yet.
2. **The lead answers** with `send_message` in that thread. The asker stops waiting only for an answer
   (not an `info` note) in the thread of its newest question to the lead, if that question was not
   passed to the user.
3. **The lead passes it on** with a new lead-only tool, `escalate_question(threadId, note)`.
   - It creates the Inbox question for the asker, with the lead's note (what it checked, its suggested
     default).
   - It tells the asker in the thread. The user's answer goes straight to the asker, as before.
   - It also works for a question sent to the lead's own id. Passing on one that is already in the
     Inbox, one from a stopped teammate, or a thread with no question to the lead is refused.
   - The Inbox item keeps the task the question was asked about, and the asker now waits on the user
     (reason `ask_user`, shown as Needs you).
4. **Straight to the user**, as before:
   - the lead's own questions;
   - any question while the lead cannot answer now: none hired, or stopped, offline, paused, stuck or
     waiting on the user itself.
5. **Never stuck.** A question the lead leaves unanswered for 10 minutes (read and forgotten, or never
   reached) is passed to the user by HQ, once, with a note saying so. The check runs on each scheduler
   tick, before and apart from assigning, against the clock events are stamped with; one asker's trouble
   is logged and never stops the others.
6. **Logged.** Every question, answer and hand-over is a `message.sent` event in the thread, shown on
   the timeline. Questions read from the messages table, so a question the lead already read with
   `check_inbox` can still be answered or passed on.
7. The `hq-protocol` skill tells every agent how this works, and tells the lead what to answer and what
   to pass on: scope, product behaviour, money and access are the user's.

## Consequences

- Fewer Inbox items: the user sees only what the lead could not settle, with the lead's suggestion.
- If the lead is slow, a question waits on it for at most 10 minutes; then the user gets it.
