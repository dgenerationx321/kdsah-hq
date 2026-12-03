# Phase 2 — Orchestration (phase plan)

Spec: full-project.md §1.9, §1.10 (incl. §1.10.1), §1.12, §1.14, §1.21 (Phase 2), §2.1, §2.4, §2.5, §2.7.
Also consulted: §1.5 (events), §1.6 (agent runtime), §1.8 (tools, hooks), §2.6 (config files).
What exists: docs/plans/phase-0.md, docs/plans/phase-1.md (Phase 1 partially signed off 2026-12-03:
docs/gates/phase-1.md; real runs 2–8 deferred, OQ-16).

Status: In progress (autonomous mode; Phase 2 started by the user 2026-12-03)
Stopped at / next step: P2-01.

---

## 1. Goal and gate

HQ runs a project end to end: the lead reads the PRD and writes a spec with questions, plans milestones
and tasks, proposes a team; HQ validates, hires, schedules, checks and gates every PR; the user approves
at exactly four points — **spec, team + plan, merge, milestone review** (§1.9).

> **Gate:** the sample e-commerce PRD in `benchmarks/` goes from upload to two merged milestones with
> exactly the four approval points, in Copilot and in Autopilot.

Like Phase 1 the gate has two halves:

1. **Automated (CI):** a scenario test drives the whole flow with fake agents whose scripts play the
   lead, the devs and the gates against HQ's real scheduler, checks runner, gate pipeline, approvals
   (test authenticator) and a local bare remote; it counts the approval points (spec, team, one merge per
   task, milestone) and asserts nothing else ever waited for the user. Once in Copilot, once in Autopilot.
2. **Real run (with the user):** the same PRD with a real lead and devs — needs the Phase 3 Inbox to be
   comfortable, so it is planned with the user (OQ-17).

Pure first (§3.3): scheduler, plan validation, team validation, gate pipeline, watchdog, recovery and
budgets are pure functions in `core` with unit tests before any wiring.

## 2. What changes from Phase 1

| Phase 1                                                   | Phase 2                                                                                                                                                   |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agents and tasks seeded by tests / gate tool              | PRD → lead → spec → plan → team proposal → approval → hiring → scheduler                                                                                  |
| Planner tools: ACL rows only                              | `create_milestone`, `create_task`, `update_task`, `propose_team`, `set_priority`, `submit_gate_report`                                                    |
| Pass-through gate runner                                  | HQ checks runner (lint, typecheck, test, build) + QA / Security / Reviewer gates                                                                          |
| Locks derived for the guard (ADR 0023)                    | Scheduler takes and releases the same locks; never runs two holders at once                                                                               |
| Recovery on daemon start                                  | + sleep detection, rate-limit pause/resume, watchdog, emergency stop, revert                                                                              |
| Usage parsers exist                                       | `Stop` → `usage.recorded`, `prices.json`, budgets (80 % warning, 100 % pause)                                                                             |
| Role file = generated text                                | Seven role files + core skills in `packages/skills`, skill layers, lock file                                                                              |
| Handoffs, typed messages, wake nudge (§1.21 Phase 2 item) | Built in Phase 1 (P1-02, P1-03: `write_handoff`, `send_message`, inbox, Stop-hook delivery, the nudge); Phase 2 attaches the handoff to the gates (P2-11) |

## 3. Task list (one PR each, in order)

| #      | Branch                   | Title                                                                           | Depends on |
| ------ | ------------------------ | ------------------------------------------------------------------------------- | ---------- |
| P2-01  | `feat/p2-contracts`      | `shared`: role/skill/price/config schemas, planner tool inputs                  | —          |
| P2-02  | `feat/p2-skills`         | `packages/skills`: seven role files and every core skill (§1.10.1)              | 01         |
| P2-03  | `feat/p2-skill-delivery` | Skill layers, stack detection + registry, lock file, delivery, knowledge        | 02         |
| P2-04  | `feat/p2-plan-core`      | `core`: plan + team validation, progress (pure)                                 | 01         |
| P2-05  | `feat/p2-scheduler`      | `core`: scheduler tick, limits, locks (pure) + daemon wiring                    | 04         |
| P2-06  | `feat/p2-prd-spec`       | PRD ingest (PDF, Markdown, paste), lead start, spec + questions → approval 1    | 02, 03     |
| P2-07  | `feat/p2-planner-tools`  | Planner MCP tools; plan rejected with reasons until valid                       | 04, 06     |
| P2-08  | `feat/p2-team`           | `propose_team` → validation → approval 2 (edit, send back); Copilot / Autopilot | 07         |
| P2-08b | `feat/p2-plan-change`    | Plan change for approved `todo` tasks (`task.revised`, hold while waiting)      | 08         |
| P2-09  | `feat/p2-hiring`         | Hiring pipeline: agents from the approved team, `joinAt`, sign-in queue         | 08, 03     |
| P2-10  | `feat/p2-checks`         | HQ checks runner at the PR head; red goes back to the author                    | 05         |
| P2-11  | `feat/p2-gates`          | Gate pipeline: QA / Security / Reviewer, rounds, escalation → approval 3        | 10         |
| P2-12  | `feat/p2-milestones`     | Milestone completion → approval 4; lead restarts with a summary                 | 11         |
| P2-13  | `feat/p2-watchdog`       | Watchdog (pure + wiring), sleep detection, emergency stop                       | 05         |
| P2-14  | `feat/p2-ratelimit`      | Rate-limit pause/resume from hooks and adapters; revert task                    | 13         |
| P2-15  | `feat/p2-cost`           | `Stop` → usage, `prices.json`, budgets and estimates                            | 05         |
| P2-16  | `feat/p2-gate`           | `benchmarks/` sample PRD, gate scenarios (Copilot, Autopilot), runbook          | all        |

Each task follows §3.2 with its own `docs/plans/p2-NN-<slug>.md`, tests first for core logic, and the
CLAUDE.md loop (PR → independent review → three CI jobs green → merge).

---

### P2-01 Contracts

- Role file schema (§1.10) and the role catalog type; skill frontmatter (`name`, `description`) and
  `skills-lock.json`; stack registry entry; `prices.json` (per-model rates, versioned); the full
  `project.json` (checks, mode, limits, §2.6) and `team.yaml`.
- Planner tool inputs: §2.4 (with ADR 0025's per-call upper limits), plus `create_milestone` and `update_task` and two `create_task`
  fields (`implements`, `sizeReason`) — ADR 0025; tools and events share their field schemas.
- Events: the §1.5 set, plus the lead's draft plan (ADR 0025: `plan.milestone.drafted`,
  `plan.milestone.removed`, `plan.task.drafted`, `plan.task.revised`, `plan.task.removed`); later
  tasks add an event only with an ADR (e.g. `task.revised` for re-planning approved work, ADR 0025 §5).

### P2-02 Skills package

- `packages/skills/roles/*.yaml`: lead, pm, frontend-dev, backend-dev, qa, security-engineer, reviewer
  (§1.10 table and schema: type, mission, tier, permissions, tools, checklist, watchdog, gate, escalation).
- `packages/skills/core/<name>/SKILL.md` for every skill in the §1.10.1 table, in the §2.7 shape (trigger
  description, hard rules, procedure, template, expected HQ rejections): `hq-protocol`, `git-workflow`,
  `lead-prd-analysis`, `lead-planning`, `lead-team-proposal`, `lead-milestone-review`,
  `pm-clarifying-questions`, `pm-spec-writing`, `dev-task-workflow`, `handoff-writing`, `qa-gate`,
  `security-gate`, `review-gate`.
- **The lead is a senior expert in whatever the project is (the user, 2026-12-03)**, not one stack:
  web, mobile, backend and APIs, data and AI/ML, infrastructure and DevOps, security, games, embedded,
  or anything else. Its role (large tier) and skills make it:
  - identify the project's domain and stack first, and plan as a senior expert of that domain would
    (its architecture patterns, risks, testing approach, performance and security concerns);
  - read any input depth — PRD, HLD, LLD — and design the architecture and data model when none is given;
  - respect a given design instead of re-inventing it (`lead-prd-analysis` classifies the input; the
    other lead skills follow it), put contracts before parallel work, and flag real gaps as questions;
  - use current docs (the stack registry allows docs domains) instead of assumptions.
- Loader + validator; tests: every role parses, every core skill listed exists and has the four parts;
  the rejections a skill names match the validators' messages.

### P2-03 Skill delivery

- Layers (base, role, stack, user custom), at most ~12 per agent, `hq-protocol` never overridable.
- Stack detection from `package.json`, lockfiles, `composer.json`, `requirements.txt`, `go.mod`; registry
  entries (domains, env names, MCP URL, notes) — the network stack layer reads them.
- Third-party skills pinned by commit + content hash in `skills-lock.json`, cached under
  `~/.kdsah-hq/skills-cache/`; trust tier shown; scripts listed.
- Delivery on hire/restart: copies into `.claude/skills/` (Claude Code) or `.agents/skills/` (Codex),
  listed in `.git/info/exclude`; the role file carries the knowledge summary (`knowledge/`).

### P2-04 Plan and team validation (pure)

- Plan: cycles in `needs`, oversized tasks (L without reason), overlapping `files` between parallel tasks
  without `shared`, unknown roles, empty acceptance, tasks outside a milestone — each a plain reason the
  lead can act on (§1.10.1 "why the lead plans the way we want").
- Team: roles in the catalog (else flagged custom), counts within machine (OQ-9 suggestion) and account
  limits, estimate vs budget; `joinAt` names a real milestone.
- Progress (§1.9): merged size ÷ total size; acceptance passing ÷ total.

### P2-05 Scheduler

- `tick(now)` exactly as §2.5: paused / emergency stop → nothing; slots from machine, account and
  project limits; ready = todo with needs done and no locked path; order by milestone, priority, size,
  createdAt; prefer the agent that did the needs; take locks on assignment (the guard's ADR 0023 order).
- Daemon: runs on relevant events and every 5 s inside the project queue; emits `task.assigned`.

### P2-06 PRD ingest, lead start, spec

- `POST /api/projects/:id/prd` (PDF, Markdown, pasted text) → stored under the project in HQ's home and
  given to the lead (OQ-18 answered: the lead's first PR adds them to `docs/prd/`); `prd.ingested`. PDF text extraction with a
  pinned MIT/Apache library (ADR). One or more documents (a PRD plus design files is fine).
- **Any depth of input (the user, 2026-12-03):** a plain PRD, or a full project document with HLD and
  LLD (architecture, data model, contracts, algorithms — like this repo's `docs/full-project.md`). The
  lead first classifies what it got (PRD only · PRD + HLD · full HLD + LLD) and says so in the spec:
  - PRD only → the lead designs: it writes the spec with the architecture and the key contracts, and
    asks the clarifying questions;
  - with HLD/LLD → the given design is the source of truth: the lead does not re-design or contradict
    it; the spec maps the documents to milestones, lists only real gaps and contradictions as questions,
    and the plan's tasks name the HLD/LLD sections they implement (tasks then carry the contracts as
    written).
  - task list for an existing project (the user, 2026-12-03; ADR 0038) → the existing code is the
    source of truth: the lead reads the repository first, writes a work brief (items L1…Ln understood,
    where they land, questions) for approval 1, and every plan task names the items it implements.
- At project creation only the lead starts (§1.9); it reads the documents and writes the spec with
  clarifying questions; HQ opens the **spec** action (approval 1); answers go back to the lead;
  `spec.approved`.

### P2-07 Planner tools

- Handlers for `create_milestone`, `create_task`, `update_task`, `set_priority`, `read_plan` (ACL rows
  exist). `plan.created` only when P2-04 validation passes; every rejection returns the reason.

### P2-08 Team proposal

- `propose_team` → validation → **team** action carrying the plan and the proposal (approval 2): approve,
  edit (count, CLI, model, names, remove a role) or send back with a comment (re-enters the lead).
- Copilot asks at every plan/team change; Autopilot auto-approves inside the user's limits (max agents,
  daily budget, allowed on-demand roles) and only notifies; outside them it still waits (§1.9).
- Approval records `plan.created` + `task.created` from the draft only while `validatePlan` reports no
  problems (carried over from P2-07, ADR 0034 §3).

### P2-08b Plan change for approved tasks

- Changing an approved `todo` task goes through the plan-change approval and is recorded as
  `task.revised` (ADR 0025 §5, ADR 0034 §4, ADR 0035 §6); the task is held while the change waits.

### P2-09 Hiring

- `team.approved` → `agent.hired` per agent (ids, names, CLI, tier, sandbox mode, account); `joinAt`
  agents join when their milestone starts; provisioning and the sign-in queue (P1-05) as Phase 1.

### P2-10 Checks runner

- HQ's own clone at the PR head runs the project's lint, typecheck, test, build (from `project.json`,
  or detected); bounded time and output; red → back to the author with the output (no gate tokens spent).

### P2-11 Gates

- The gate pipeline (§2.5) is a pure `core` function over projections, unit-tested before wiring.
- On green checks: dispatch the gates the task and project need; gate agents read the diff and handoff,
  `submit_gate_report`; any fail → back to the author with findings; rounds per gate (default 3) → lead →
  user (**escalation** action); all pass → **merge** action (approval 3, passkey-bound as today).

### P2-12 Milestones

- Last task of a milestone merged → **milestone** action (approval 4) with the demo notes and preview
  instructions; approval → `milestone.completed`, next milestone; the lead restarts with a summary built
  from events (plan, decisions, open issues).

### P2-13 Watchdog, sleep, emergency stop

- Watchdog (§2.5) and the sleep/recovery decisions are pure `core` functions, unit-tested before wiring: per role idle window → nudge → restart with resume prompt → escalate; also decides
  about offline agents (Phase 1 left them to it). Sleep: a clock gap triggers the recovery pass.
- Emergency stop: one call (API, CLI) stops every agent of a project or all projects; `emergency.stop`.

### P2-14 Rate limits, revert

- Pause/resume decisions are pure (`core`), unit-tested before wiring. `Notification`/`Stop` signals and the adapters' detectors → `paused` with the reset time → auto-resume
  (`ratelimit.*`); no task fails for it. Revert task: revert PR/MR via the provider, task back to todo.

### P2-15 Cost

- `Stop` hook reads new usage from `transcript_path` (adapters' `parseUsage`, offset kept per agent) →
  `usage.recorded`; `prices.json` (updatable without a release); API mode: cost per agent/task/day, daily
  and per-project caps (80 % warning, 100 % pause); subscription mode: tokens + API-equivalent.

### P2-16 Gate

- `benchmarks/ecommerce/PRD.md` (the sample) and fake-agent scripts for lead, devs and gates.
- Scenario: upload → spec approval → team + plan approval → tasks built, checked, gated, merged (one
  merge approval each) → milestone 1 review → milestone 2 … → review; asserts the approval kinds and
  counts, in Copilot and Autopilot. Runbook for the real run (OQ-17).

## 4. Decisions taken (no question needed)

- Scheduler, validation, gates, watchdog, budgets: pure `core` functions returning events/actions; the
  daemon executes them in the project queue (as reconcile and recovery do today).
- Locks keep ADR 0023's rule (first assigned holds); the scheduler simply never assigns a task whose
  paths are held.
- Approvals stay passkey-bound (ADR 0011) at all four points.
- The lead takes a PRD or a full HLD/LLD document and never re-designs a given design (the user,
  2026-12-03; P2-02, P2-06). The network presets keep their built meaning (OQ-15, accepted by the user
  2026-12-03).

## 5. Open questions (also in docs/open-questions.md)

- **OQ-17** How is the Phase 2 gate run with real agents before the Phase 3 Inbox exists? — the four
  approvals need a screen to read the spec, the team card and the merge diff — Default: the automated
  gate (fake agents) closes Phase 2; the real-agent run of the sample PRD happens once the Phase 3 Inbox
  lands, alongside the deferred Phase 1 runs.
- **OQ-18** Where does the PRD and the spec live in the user's repo? — §2.6 lists `docs/prd/` as
  committed, but HQ never writes to tracked files itself (ADR 0014) — Default: HQ keeps the uploaded
  file in its home; the lead's first PR adds `docs/prd/<name>` and the spec there, so it reaches the
  default branch only through a merge the user approves.
