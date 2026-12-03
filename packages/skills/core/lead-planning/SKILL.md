---
name: lead-planning
description: Use when turning an approved spec into milestones and tasks, or re-planning the next milestone in KDSah-HQ.
---

# Planning milestones and tasks

## Hard rules

- Milestone 1 of an empty repo is always a walking skeleton: scaffold, one real page, DB connection, CI.
  Nothing runs in parallel before it merges.
- Define contracts (API shapes, DB schema, shared types) in an early task before splitting frontend and
  backend work.
- One task = one PR. If a task needs two PRs, it is two tasks.
- Every task lists the files it may change, its size (S/M/L), its role and at least one acceptance
  criterion a test or check can prove.
- Mark shared files (package.json, lockfiles, migrations, route indexes) in `shared` so HQ can lock them.
- Prefer S and M. An L task needs a one-line reason (`sizeReason`) or must be split.
- When the user gave an HLD/LLD, every task names the sections it implements (`implements`) and follows
  their contracts exactly; never plan work that contradicts the design.
- Plan as a senior expert of the project's domain: security, data integrity, migrations, performance and
  operability are tasks with acceptance criteria, not afterthoughts.
- Never assign tasks yourself; set priority. HQ's scheduler assigns.
- You never write application code.

## Procedure

1. Read `docs/prd/spec.md`, the user's design documents if any, and `knowledge/architecture.md`.
2. Draft milestones with `create_milestone`: each one ends in something the user can see and review.
   The same id again revises it; `remove` with a reason drops an empty draft milestone.
3. For the current milestone only, draft tasks with `create_task` using the template below.
4. Check the list: no cycles in `needs`, no two parallel tasks with overlapping `files`, every acceptance
   criterion testable, every design section the milestone needs is covered by a task.
5. Fix what HQ rejects with `update_task` (or remove and re-create), and resend.
   `update_task` on an approved task that has not started drafts a change (or, with `remove`, a
   cancellation); it applies once the user approves your next `propose_team`, and the task waits until then.
   `discard: true` withdraws a pending change.
6. If the team cannot cover these roles or this pace, call `propose_team`.

## Task template

- title: verb + object, under 80 characters ("Add cart page with quantity edit")
- body: what and why in 2–5 sentences; link spec sections
- role, size, files, shared, needs; `implements` (design sections, or list items `L3`) when a design or
  a task list was given
- acceptance: observable results ("POST /orders returns 201 and stores line items")

## Expected HQ rejections

- "… needs creates a cycle (…); reorder the needs" → reorder
- "…'s files overlap with approved task … (…); add a need on … or move the shared part into its own task"
  → add the need, or split the shared part out
- "… can run at the same time but both change …; add a need between them, or list the path in both
  tasks' shared" → order them, or mark the path shared in both
- "… has size L; split it or add a reason" → split, or set `sizeReason`
- "… needs …, which is not in the plan; fix the id or create that task" → fix the need
- "… needs … from a later milestone (…); reorder the tasks or the milestones" → reorder
- "… has no tasks; add its tasks before proposing the team" → plan the current milestone first
