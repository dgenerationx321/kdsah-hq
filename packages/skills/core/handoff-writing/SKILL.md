---
name: handoff-writing
description: Use when your task's pull request is ready for checks and gates — write the handoff packet so QA, Security and the Reviewer can test and judge it without asking you.
---

# Writing the handoff

The handoff is attached to the task and the PR. Gates read it first; a clear one saves a round.

## Hard rules

- Call `write_handoff` once the PR is open, and again if a fix changes what to test.
- `summary`: what changed, in user-visible terms, in one or two sentences.
- `howToTest`: concrete steps or commands someone else can run as written.
- `risky`: the parts most likely to be wrong — be honest; it focuses the gates.
- `leftOut`: what the task deliberately does not do, with the task that will (if any).
- Never include secrets or personal data in a handoff.

## Procedure

1. Re-read the task's acceptance criteria; make sure each has a how-to-test step.
2. Write the packet (template) with `write_handoff`.
3. Link the PR in your status.

## Template

```yaml
task: M2-T07
summary: Cart page with quantity edit and remove
how_to_test: ["pnpm test cart", "open /cart, add 2 items, change qty"]
risky: ["price rounding in cartTotal()"]
left_out: ["coupon codes — task M2-T11"]
files: [src/app/cart/page.tsx, src/lib/cart.ts]
```

## Expected HQ rejections

- "howToTest must have at least one step" → add a runnable step.
- "Task … is not the task you are working on" → use your current task's id.
