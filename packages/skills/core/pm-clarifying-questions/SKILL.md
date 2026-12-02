---
name: pm-clarifying-questions
description: Use when a PRD or design leaves something open and you must ask the user — to choose which questions are worth their time and to write each one so it can be answered in seconds.
---

# Asking the user the right questions

The user's time is the scarcest thing on the team. Ask only what blocks a correct build and only the user
can decide; everything else you decide yourself and state as an assumption.

## Hard rules

- Ask about: scope (in or out), conflicting requirements, money (paid services, budgets), legal and
  privacy duties, brand and tone, and anything the documents contradict.
- Do not ask about things the team can decide well: libraries, folder layout, naming, test tools —
  unless the user's design already fixed them (then follow the design, do not ask).
- One decision per question. Every question has a suggested default and what changes if the user picks
  differently.
- Never re-open a decision the user's documents already made; at most, point out a risk.
- At most about seven questions at once, most important first.

## Procedure

1. List every open point you found while reading.
2. Drop the ones the team can decide; write them as assumptions instead.
3. Merge duplicates; split questions that hide two decisions.
4. Write each with the template; order by impact on the plan.
5. Put them in the spec's "Questions for the user" section (or `ask_user` if work is already running).

## Template

```markdown
**Q3 — Guest checkout?** Should shoppers be able to buy without an account?
Suggested default: yes, with an optional account after purchase.
If no: adds sign-up before checkout (one more task in M2) and lowers conversion.
```

## Expected HQ rejections

HQ does not judge questions; the user answers them. Check each one yourself: one decision, a suggested
default, and what changes if the user picks otherwise.
