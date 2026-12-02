# ADR 0028: Skill delivery — layers, the lock file, stack detection and knowledge

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-03)

## Context

§1.10 and §1.10.1 say what each agent gets: about 12 skills from four layers (base, role, stack, user
custom); third-party skills pinned to a commit and hashed in `skills-lock.json`, cached under
`~/.kdsah-hq/skills-cache/<source>@<sha>/`, trust tier shown and scripts listed on install, updates with
a diff; project skills in `<repo>/.kdsah-hq/skills/`, which may add addenda to core skills but never
override `hq-protocol`; copies (not symlinks) into `.claude/skills/` or `.agents/skills/`, excluded from
git; a stack registry whose detected entries add domains, env names, notes and the exact versions from
the lockfile to every agent's context; and a `knowledge/` summary in every role file. Several technical
details are open: how a skill is scoped to a role or agent, what the hash covers, the order when there
are more than 12, which tier a skill gets, where the adapter's skills folder is named, and how a skill
folder the repository itself tracks is protected.

## Decision

1. **Scope.** A `skills-lock.json` entry may carry `scope: { roles?, agents?, stacks? }`; with no scope
   it applies to every agent. A project skill's `SKILL.md` frontmatter may carry the same
   `scope: { roles?, agents? }`. Each list, when present, must match (role id, agent id, a detected
   stack id).
2. **Layers and order** (`core/skills/resolve.ts`, pure): base core skills, the role's core skills, the
   role file's third-party skills, user custom (project skills, then locked skills of no other layer),
   stack (locked skills whose scope names a detected stack, or that a detected registry entry lists).
   Over 12, the lowest layers are dropped first (stack, then custom); base and role core skills are never
   dropped. Each drop is a warning.
3. **Precedence.** One skill per name, the first layer wins. Nothing replaces a core skill: a project
   skill named after a core skill becomes that skill's addendum (appended under "Project addendum"), and
   is ignored with a warning when it names `hq-protocol`; a third-party skill named after a core skill is
   skipped with a warning. A third-party skill is delivered only when it is in the lock file; a role file
   pin whose `ref` differs from the lock is skipped with a warning.
4. **Hash.** SHA-256 over the lines `<sha256 of the file>  <path>\n`, one per file, sorted by POSIX path
   relative to the skill folder (the `sha256sum` manifest format). A folder with a symbolic link, more
   than 200 files or more than 5 MB is refused. Scripts: files under `scripts/`, files with a script
   extension (`.sh`, `.py`, `.js`, `.ts`, `.ps1`, `.bat`, `.cmd`, `.rb`, `.pl`, `.php` and their variants)
   or starting with `#!`.
5. **Cache and verification.** Third-party skills are fetched with git (one commit, shallow; a full
   fetch when a server refuses one) from `https://github.com/<source>` into a temporary bare repository,
   and the skill's files are read straight from the commit's tree (`ls-tree` + `cat-file`) — no
   checkout, so the user's git settings (line endings, filters, links) cannot change a byte, and a
   committed symbolic link is never followed (a link or submodule inside the skill refuses it). File names must be safe on every OS (no backslash, colon, control character, trailing dot or space, or Windows device name), and every write is checked to stay inside its folder. The skill
   is the folder whose `SKILL.md` names it (`skills/<skill>/` first). The files go to
   `~/.kdsah-hq/skills-cache/<owner>/<repo>@<sha>/<skill>/`, staged and moved into place. One skill is
   fetched or verified at a time (single flight per skill). Before every delivery the cached copy is
   hashed again; a mismatch is refetched once, and a skill still not matching the lock is not delivered
   (fail closed, warning), removed from the cache and not retried for five minutes.
6. **Trust tier.** `official` when a shipped stack registry entry lists the skill (the vendor's own),
   `verified` when its source is on HQ's shipped verified list, else `community`. The tier is stored in
   the lock at install. Install and update are service functions (`previewSkill`: tier, scripts, files
   and a diff against the locked version; `installSkill`: writes the lock entry). The screen that calls
   them is Phase 3's Settings.
7. **Delivery.** `AgentAdapter.skillsDir` names the folder (`.claude/skills` for Claude Code,
   `.agents/skills` for Codex and the fake agent; a §1.6 interface addition). On every hire or restart HQ
   writes each resolved skill to `<skillsDir>/<name>/` from the exact bytes it read and verified (never
   re-read from disk at copy time), removes the ones it wrote before and no longer delivers, never touches
   a folder git tracks, one it did not write, or a skills folder that is a link (warnings), and lists each
   delivered folder in `.git/info/exclude`. What it wrote is recorded in HQ's home
   (`projects/<id>/agents/<agent>.skills.json`, outside the workspace), validated on read — only the two
   known skill folders and single-segment names — and written before any copy, so a crash midway is
   cleaned up next time. Skill delivery never stops an agent from starting: on any error the agent starts
   with its role file, and every folder the record names stays excluded.
8. **Stack.** Detection reads `package.json`, `composer.json`, `requirements.txt`, `go.mod` and the
   lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `composer.lock`) for package names and
   exact versions; registry entries come from `packages/skills/registry/` and the project's
   `.kdsah-hq/registry/` (project entries replace shipped ones with the same id). The role file gets a
   "Stack" section (each detected stack with its versions — exact from a lockfile, else the declared range,
   marked so — and notes). A yarn.lock name with several versions counts the one whose specs include the
   range `package.json` declares. Only the repository root's files are read (packages inside a monorepo
   are not yet). Detection is cached per project for 5 s and re-read only when a file changes. The
   detected entries' domains are **not** added to the network list yet: §1.7 says stack domains are
   confirmed at setup, and that is the user's decision (OQ-20).
9. **Knowledge.** The role file's "Project knowledge" section is built from `knowledge/`: the opening of
   `architecture.md` and `conventions.md` (about 600 characters each), the names of `decisions/` (up to 10) and the last five lines of `lessons.md`, at most 2,000 characters, each with the path of the full
   file. With no `knowledge/` folder the section says so. The role's mission and checklist come from its
   role file in `packages/skills/roles/`.

## Consequences

- The lock stays the single truth for third-party code; a skill never runs unpinned or unverified.
- The network stack layer stays empty until OQ-20 is answered; `SkillContext.stacksOf` is ready for it.
- Unknown stacks (the lead proposes an entry, the user confirms) arrive with the lead's tools (P2-06/07).

## Spec sections changed

§1.6 (`skillsDir`), §1.10 (scope, order, hash, tier), §2.6 (what HQ copied is recorded in HQ's home).
