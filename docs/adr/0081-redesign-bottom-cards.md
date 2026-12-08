# ADR 0081: The cards under the office: a question, recent activity, active tasks (redesign R6)

Date: 2026-12-09 · Status: Accepted (the user's redesign) · Adds to §1.15 (Office screen)

## Context

The user's reference ends with three cards under the office: a teammate's message with a Reply
button, recent activity, and active tasks.

## Decision

1. **A question for you.** This is the newest open question item, shown with its agent's name (which
   opens the drawer) and answered right there.
   - It is the Inbox's own `QuestionCard`, so the approval rules do not change: an answer is confirmed
     with the passkey, as in the Inbox.
   - The card is keyed by the question, so a newer question never inherits a typed answer.
   - Focus stays in the card when the question is decided.
   - When no question waits, the card says so.
2. **Recent activity.** The last five events worth reading, newest first, described as the Timeline
   describes them (in Hindi and English).
   - The chatter stays out: each tool call, usage, blocked hosts, issued credentials.
   - The events are read again at most every two seconds while the stream moves, from a page of 200,
     so the chatter still leaves five to show.
   - A failed read is tried again after five seconds, and an older answer never overwrites a newer one.
   - A link leads to the whole Timeline.
3. **Active tasks.** Up to five tasks under way, furthest along first, each with its id, title, assignee
   and stage (the Plan's column names). A task opens its agent's drawer, and a link leads to the Plan.
4. The cards sit under the office in three columns (lg), stacked on narrower windows, as a named region.

## Consequences

The user can answer a teammate, see what just happened and follow the work without leaving the office.
Every element leads to its full screen.
