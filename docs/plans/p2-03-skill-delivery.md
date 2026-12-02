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
