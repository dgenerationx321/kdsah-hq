# P2-02 Skills package

Spec: full-project.md §1.10, §1.10.1, §2.7; ADR 0025 (the lead takes any input depth).
Goal: `packages/skills` ships the seven v1 role files and every core skill, validated, so later tasks
deliver them to agents (P2-03) and score them in benchmarks (P2-16).
Branch: `feat/p2-skills`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P2-03.

## Design

- `roles/*.yaml`: lead, pm, frontend-dev, backend-dev, qa, security-engineer, reviewer — the §1.10 table
  (type, tier, who writes, who blocks) and schema; Security is the §1.10 example verbatim; QA writes test
  paths only; devs' `write: ["**"]` is narrowed by the guard to the task's files.
- `core/<name>/SKILL.md`: the 13 skills of §1.10.1 in the §2.7 shape (trigger description, hard rules,
  procedure, template, expected HQ rejections); `lead-planning` keeps §2.7's text and adds the design
  rules.
- The lead is a senior expert in whatever the project is (the user, 2026-12-03): `lead-prd-analysis`
  classifies the input (PRD only · PRD + HLD · full HLD + LLD), treats a given design as the source of
  truth and designs only when none is given; the role's mission and checklist say the same.
- `src/index.ts`: `loadRole(s)`, `loadCoreSkill` (frontmatter + four parts), `coreSkillsFor(role)`
  (base `hq-protocol`, `git-workflow`, then the role's own), `allCoreSkills`, `coreSkillDirs`.

## Tests

- All seven roles load, named after their files; the §1.10 table holds; QA writes tests only; Security
  blocks on critical/high.
- The core skill folders are exactly the §1.10.1 set (13), each in the §2.7 shape with matching
  frontmatter; every role gets the base skills first and stays within ~12.
- The lead's input classification and design rule are in its role and skills.
- The "expected HQ rejections" text is matched against the validators when they exist (P2-04, P2-07).
