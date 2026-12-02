# P2-03 Skill delivery

Spec: full-project.md §1.6, §1.7 (stack layer), §1.10, §1.10.1, §2.6; ADR 0028.
Goal: every hired or restarted agent gets its resolved skills (base, role, stack, user custom; at most
~12) copied into its workspace, third-party skills pinned and hash-verified, the stack's exact versions
and notes and a `knowledge/` summary in its role file, and the stack's domains in its network list.
Branch: `feat/p2-skill-delivery`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Design (ADR 0028)

- `shared`: `AgentAdapter.skillsDir`; lock entry `scope`; project skill frontmatter `scope`.
- `core/skills/resolve.ts` (layers, precedence, addenda, cap); `core/skills/diff.ts` (update diff);
  `core/stack/detect.ts` (entries × manifest → stacks with versions); `core/knowledge/summary.ts`.
- `packages/skills/registry/*.yaml` (shipped stack entries) and `loadRegistry`; verified sources list.
- `daemon/skills/`: `manifest.ts` (package files and lockfiles → names and versions), `folder.ts`
  (read, hash, scripts; symlink and size limits), `cache.ts` (git fetch at a commit, verify),
  `install.ts` (`previewSkill`, `installSkill`), `deliver.ts` (copy, HQ manifest, tracked-folder guard),
  `context.ts` (per project: stacks, knowledge, project skills, lock).
- `workspace/plain.ts`: role mission and checklist from the role file, Stack and knowledge sections,
  skills delivered, exclude block; `network.ts`: stack domains.

## Tests

- Resolve: base and role first; scope by role, agent and stack; addenda; `hq-protocol` never replaced;
  third-party only when locked (and the role pin's ref matches); the cap drops stack, then custom.
- Detect: each manifest kind; exact versions from each lockfile; project entries replace shipped ones.
- Knowledge summary: sections, limits, none.
- Folder hash stable across OSes (POSIX paths, sorted); symlink and size refusals; scripts listed.
- Cache: fetch from a local bare repo at a commit, find the skill folder, verify, refetch on mismatch,
  refuse on a lasting mismatch.
- Install: preview (tier, scripts, diff) and lock entry written.
- Delivery: copies to the adapter's folder, removes stale HQ copies, leaves tracked or foreign folders,
  exclude lists them; a real provision gives the role file its mission, stack and knowledge.

## Review fixes (independent review of PR #44)

- Delivery record moved to HQ's home and validated (known folders, single-segment names); skills folders
  reached through a link are never written; record written before copying; copies from verified bytes.
- Third-party skills read from the commit's tree (no checkout: line endings, filters and links cannot
  change a byte or escape the repository); single flight per skill; a lasting mismatch backs off.
- A broken repository file never stops an agent (delivery errors are warnings; guarded folder reads;
  each project registry file on its own).
- Stack detection cached (5 s, re-read on change); stack domains not wired into the network until OQ-20.
- yarn.lock picks the declared range's version; declared ranges marked; registry skills go only where
  their stack is detected; skill names compare case-insensitively; every skip warns.
- Tests for each, including a hostile record, committed links, autocrlf and concurrent starts.
- Second review: tree names unsafe on Windows (backslash, colon, devices, trailing dot) refused and
  every write confined to its folder; tracked folders compared case-insensitively.
- Third review: files that collide by case or Unicode normalization refused; HQ's own folders compared
  by exact name (Linux keeps `React` and `react` apart).
