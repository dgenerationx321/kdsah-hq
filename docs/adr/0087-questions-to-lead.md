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
   (`needs_input`, as before). No Inbox item is created.
2. **The lead answers** with `send_message` in that thread. The asker stops waiting, unless the user
   still has another of its questions open.
3. **The lead passes it on** with a new lead-only tool, `escalate_question(threadId, note)`.
   - It creates the Inbox question for the asker, with the lead's note (what it checked, its suggested
     default).
   - It tells the asker in the thread. The user's answer goes straight to the asker, as before.
   - Passing on a question that is already open, or a thread with no teammate's question to the lead,
     is refused.
4. **Straight to the user**, as before:
   - the lead's own questions;
   - any question while there is no active lead (none hired, stopped, or offline).
5. **Logged.** Every question, answer and hand-over is a `message.sent` event in the thread, shown on
   the timeline. Questions read from the messages table, so a question the lead already read with
   `check_inbox` can still be answered or passed on.
6. The `hq-protocol` skill tells every agent how this works, and tells the lead what to answer and what
   to pass on: scope, product behaviour, money and access are the user's.

## Consequences

- Fewer Inbox items: the user sees only what the lead could not settle, with the lead's suggestion.
- If the lead is slow, a question waits on it. The lead's unread-mail nudge (ADR 0073) wakes it, and an
  offline lead sends questions straight to the user.
