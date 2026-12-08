# ADR 0080: The office's right panel: team status, the lead's card, quick actions (redesign R5)

Date: 2026-12-09 · Status: Accepted (the user's redesign) · Adds to §1.15 (Office screen)

## Context

The user's reference puts a panel beside the office: who is on the team and how each one is doing, an
"AI agent" card, and quick actions. Our product has no separate AI assistant; the lead is the agent the
user works with. Some of the reference's actions ("Create task", "Start meeting") are not things HQ
does, because the lead plans the work.

## Decision

1. **Team status.** The team in hiring order (the order `1`–`9` select), each row with its name, role
   and status (shape and words, the same as Home and Team).
   - A row opens the agent's drawer.
   - Pointing at a row, or focusing it, marks the agent in the office with the selection ring. Leaving
     the row marks the selected agent again.
2. **The lead's card.** It shows:
   - the lead's status;
   - its latest message to the team or the user, on one line and cut to 160 characters (sent from the
     lead's own id or from `lead`);
   - where the spec stands and the plan's milestones;
   - "The lead waits on you" with a link to the Inbox when the lead has an open item.
3. **Quick actions.** Only things HQ does: send a PRD or notes, open the Inbox, pause or resume, and
   the command palette.
4. **Layout.** On wide windows (xl) the panel sits beside the office, 18rem wide. On narrower ones it
   sits below. It is an `aside` named for screen readers.

## Consequences

- Who does what, and what the lead is up to, are readable without leaving the office.
- Every element leads to a real screen or action.
