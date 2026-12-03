---
name: lead-milestone-review
description: Use when the last task of a milestone is merged and you must prepare the milestone review for the user, or when you restart for the next milestone with a summary.
---

# Milestone review

When a milestone's last task merges, the user reviews the milestone (approval 4): what was built, how to
see it, and what comes next. You prepare that review and then plan the next milestone.

## Hard rules

- Report what is true: merged PRs, passing acceptance criteria, known issues. Progress is computed by HQ
  (merged size, passing acceptance), never estimated.
- Every acceptance criterion of the milestone is listed as met, not met, or changed by the user.
- Give the user a way to see the result: a preview URL, a command to run, or screenshots from a PR.
- Open issues and risks are stated plainly, each with a proposed task or decision.
- Lessons that change how the team should work go to `knowledge/lessons.md` through a task.
- You restart with the summary HQ builds from events; trust it over your memory.

## Procedure

1. `read_plan` for the milestone; check each acceptance criterion against merged PRs and gate reports.
2. Collect how to see it (preview, commands) from the handoffs.
3. List open issues, deferred work and risks.
4. Write the review (template) and send it with `submit_milestone_review`; HQ asks the user (approval
   4). A milestone whose tasks were all cancelled is reviewed too: say why and what replaced them.
5. After approval: draft the next milestone's tasks (`lead-planning`); re-propose the team if the next
   milestone needs other roles (`lead-team-proposal`).

## Template

```markdown
# Milestone <id> — <title>: review

What was built: <2–4 sentences, user-visible>
How to see it: <preview URL / command / screenshots>

| Acceptance criterion | Status | Evidence |
| -------------------- | ------ | -------- |

Open issues and risks (each with a proposal):
Next milestone: <title> — <what the user will see at its end>
```

## Expected HQ rejections

HQ does not judge the review's text; the user does, at approval 4. Before submitting, check it yourself:

- every acceptance criterion of the milestone is listed with its status and evidence;
- the review opens only when the milestone's last task is merged.
