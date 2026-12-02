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
- Gates: QA on every project; a Reviewer on every project; Security from the milestone that touches
  auth, payments, personal data, secrets or public endpoints (`joinAt`).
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
5. Call `propose_team`; fix what HQ rejects; wait for the user's approval (or their edits).
6. Mid-project: re-propose to add a gate or retire an idle agent; it goes through approval again.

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

- "unknown role" → use a catalog role, or keep it and explain why (it is shown as custom)
- "more agents than this machine or account allows" → reduce `count` or `parallelMax`
- "estimate exceeds the budget" → smaller team, fewer parallel agents, or ask the user
- "joinAt names no milestone" → use a milestone id from the plan
