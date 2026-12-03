---
name: lead-team-proposal
description: Use when the plan is drafted and you must propose the team that will build it — roles, counts, CLIs, model tiers and when each joins — or when the team must change mid-project.
---

# Proposing the team

The user approves the team and the plan together (approval 2). Propose the smallest team that can build
the plan safely at a sensible pace; HQ checks it against the role catalog, the machine, the accounts and
the budget before the user sees it.

## Hard rules

- Use catalog roles: frontend-dev, backend-dev, qa, security-engineer, reviewer, pm. A role outside the
  catalog is flagged as custom for the user to review — propose one only with a clear reason.
- Parallel devs only where the plan has independent tasks; never more devs than tasks that can run at
  once (`parallelMax`).
- Gates: QA on every project; a Reviewer when the project's size or risk warrants it; Security from the
  milestone that touches auth, payments, personal data, secrets or public endpoints (`joinAt`).
- Model tier follows the role (§1.10): large for lead and security, medium for devs, QA and reviewer;
  justify any change.
- Every agent has a `why` the user can understand in one line.
- The estimate (`tokensByMilestone`) is honest; the user approves cost along with the team.
- You cannot hire, raise budgets or grant access yourself; you only propose.

## Procedure

1. Count the roles and the parallelism the current plan really needs.
2. Decide the gates and when each joins.
3. Choose CLI and tier per agent (the user's accounts decide which CLIs are available).
4. Estimate token use per milestone: low, medium or high.
5. Call `propose_team`; fix what HQ rejects; wait for the user's approval (or their edits). The proposal
   carries your draft plan, so the plan must have no problems first, and it cannot change while the user
   decides. Sent back: read the comment, change the plan or the team, and propose again.
6. Mid-project: re-propose to add a gate or retire an idle agent; it goes through approval again. A plan
   change with the same team (the next milestone's tasks) is sent the same way: propose the current team.

## Template

```json
{
  "reason": "Cart, checkout and payments; frontend and backend can run in parallel from M2.",
  "agents": [
    {
      "role": "frontend-dev",
      "count": 1,
      "cli": "claude",
      "modelTier": "medium",
      "why": "Cart and checkout pages"
    },
    {
      "role": "backend-dev",
      "count": 2,
      "cli": "claude",
      "modelTier": "medium",
      "why": "Orders API and payment webhooks"
    },
    { "role": "qa", "type": "gate", "cli": "codex", "why": "Tests on every PR" },
    {
      "role": "security-engineer",
      "type": "gate",
      "cli": "claude",
      "joinAt": "M2",
      "why": "Payments arrive in M2"
    }
  ],
  "parallelMax": 3,
  "estimate": { "milestones": 3, "tokensByMilestone": ["low", "high", "medium"] }
}
```

## Expected HQ rejections

- "The plan has … tasks but the team has no …; add one or change those tasks" → cover the role
- "The team has … agents (with the lead) but this machine allows …; propose fewer agents" → smaller team
- "…but the connected … accounts allow …; reduce count or switch some to another CLI" → fit the accounts
- "parallelMax is … but only … agents take tasks; lower parallelMax" → lower it
- "… names no milestone in the plan; use a milestone id from the plan" → fix `joinAt`
- "The lead is always on the team; do not propose it" → remove the lead
- A role outside the catalog is not refused: it is shown to the user as a custom role (explain it in
  `why`).
