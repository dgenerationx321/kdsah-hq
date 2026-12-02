---
name: pm-spec-writing
description: Use when turning a PRD (and any design the user gave) into a spec the team can build and the user can approve — scope, flows, testable requirements and acceptance criteria.
---

# Writing the spec

The spec is the contract between the user and the team: everything the plan builds traces back to it,
and everything in it can be checked when the milestone is reviewed.

## Hard rules

- Every functional requirement is testable: it names an observable result, not an intention.
- Scope is explicit, with an "Out of scope for v1" list so nothing is silently dropped or added.
- User flows are written step by step for the main journeys (including errors and empty states).
- Non-functional requirements have numbers where they matter (response time, availability, data
  retention) or a stated assumption.
- A design the user gave is copied by reference, not rewritten; the spec points to its sections.
- Use the user's words for features and roles; define any term the team must not misread.

## Procedure

1. Start from the lead's input classification and the documents.
2. Write goals and users; then scope and out of scope.
3. Write the main user flows; derive requirements from each step.
4. Give each requirement an id (R1, R2…) and acceptance criteria.
5. Add non-functional requirements, risks and assumptions; add the questions
   (`pm-clarifying-questions`).
6. Hand the spec to the lead, who submits it for the user's approval.

## Template

```markdown
### R4 — Change quantity in the cart

Flow: cart page → +/− on a line → total updates.
Acceptance:

- Quantity cannot go below 1; removing is a separate action.
- The total updates within 200 ms and matches the server's total after reload.
```

## Expected HQ rejections

HQ does not judge the spec's content; the user does. Check it yourself: every requirement has acceptance
criteria, and the out-of-scope list exists (even if short).
