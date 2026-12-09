# ADR 0089: The owner's chat with the lead (OQ-39)

Date: 2026-12-10 · Status: Accepted (the user's choice) · Adds to §1.8 and §1.15

## Context

In the first local runs the user wanted a place to talk to the lead: ask how far the work is, who did
what, and tell it what to do next. The spec gave the user only the PRD upload (before the spec is
approved), the send-back comments, and answers to questions. The user chose a chat with the lead, laid
out like a messenger.

## Decision

1. **Where.** A "Talk to the lead" chat sits in the lead's card in the office's side panel, so the office
   stays in view. The panel's quick actions have a button that jumps to it. "Make bigger" gives it more
   height.
2. **How it reads.**
   - The user's messages are on the right: one tick when sent, two once the lead has read them
     (`check_inbox` marks delivery).
   - The lead's answers are on the left. Every message shows its time.
   - "… is replying" shows while the user's newest message has no answer and the lead is at work, for
     at most 10 minutes.
   - Only the chat is listed: the user's chat messages (the only questions the user sends the lead) and
     the lead's answers in those threads. Approval decisions, send-backs and questions the lead passes on
     stay in the Inbox. An index on the messages' sender and recipient keeps the read cheap.
   - Enter sends and Shift+Enter starts a new line. The log is announced politely.
   - Light and dark themes, Hindi and English.
3. **API.**
   - `POST /api/projects/:id/lead-chat` sends a \`question\` from \`user\` to \`lead\` in a new thread and
     wakes the lead. It is refused while the project has no lead.
   - `GET /api/projects/:id/lead-chat` lists the newest messages between the user and the lead, with
     read times and whether the lead is replying.
   - Both are UI routes (the browser token). An agent's token cannot speak as the user.
   - The messages table is the source, because delivered messages leave the projection (ADR 0008).
4. **The lead answers** with \`send_message\` to \`user\` in the same thread. The \`hq-protocol\` skill tells
   it:
   - to quote HQ's own numbers from \`read_plan\`, never its guess of progress;
   - that a request to change the work becomes a plan or team proposal, which the user approves as
     usual. **A chat message is never an approval.**
5. **Logged.** Every message is a \`message.sent\` event on the timeline.

## Consequences

- The owner can follow and steer the team without leaving the office. Each message wakes the lead, which
  costs its model's usage.
- In Lite mode, code running as the user can read the local token and post as the user. That is the same
  limit as for PRD uploads and comments (ADR 0011). Approvals still need the passkey or its window.
