# P1-07 Agent workspace: generated files, git hooks, identity rules

Spec: full-project.md §1.11 (commit author `Meera (KDSah-HQ)`, `HQ-Task:` trailer, default branch
protected three ways), §1.12, §1.13 (secrets committed by an agent: pre-commit scan), §2.6 (per-agent
workspace, role file, include line, `info/exclude`, regenerated on every restart); ADR 0009 (the
guard refuses hook bypasses); ADR 0014.
Goal: every agent clone carries HQ's role file and git hooks that stop pushes to the default branch,
force pushes, deleting protected refs, commits off a task branch, commits under another identity and
committed secrets — rewritten on every start.
Branch: `feat/p1-workspace-hooks`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-08.

## Design

- **Hook policy** (`adapters-git/src/hooks/policy.ts`, pure, unit-tested):
  - `parseBranch(agentId, branch)`: `<agent>/<task-id>-<slug>` (`M\d+-T\d+`, slug `[a-z0-9-]+`) →
    task id, or the reason it is refused.
  - `checkPush(lines, { defaultBranch, agentId, isAncestor })`: refuses a push to the default branch,
    deleting any branch or tag, a non-fast-forward (force) update, a remote ref that is not the agent's
    own task branch, and any tag push.
  - `scanSecrets(addedLines)` / `secretFile(path)`: a built-in pattern set (private keys, AWS, GitHub,
    GitLab, Slack, Stripe, Google, OpenAI, Anthropic tokens; `.env`, `*.pem`, `id_rsa`-style files).
    Gitleaks proper is the Phase 2 Security gate.
- **Hook runner** (`adapters-git/src/hooks/runner.ts`, built to `dist/hooks/runner.js`, exported as
  `@kdsah-hq/adapters-git/git-hook`): reads `.git/kdsah-hq/hooks.json` (version, agent id, author
  identity, default branch) and runs:
  - `pre-push`: `checkPush` on git's stdin (ancestry via `git merge-base --is-ancestor`; an unknown
    remote object counts as a force push — "fetch first");
  - `pre-commit`: the current branch must be the agent's task branch; the author must be HQ's identity
    for this agent; staged additions are scanned for secrets and secret files;
  - `commit-msg`: adds (or replaces) the `HQ-Task: <task id>` trailer from the branch name.
- **Install** (`installGitHooks`): writes the config and three `#!/bin/sh` shims that `exec` Node on the
  runner (absolute, quoted paths; Git for Windows runs them with its own sh), mode 755; sets local git
  config `core.hooksPath` to the clone's own `.git/hooks` (a global `core.hooksPath` in the user's
  `~/.gitconfig` would otherwise silence them), `user.name` `<Name> (KDSah-HQ)`, `user.email`
  `<agent>+<project>@kdsah-hq.invalid`, `commit.gpgsign false`, `tag.gpgsign false` (never the user's
  signing key).
- **Role file** (`daemon/src/workspace/role-file.ts`): generated markdown — who the agent is, the task
  protocol, the hard rules — extendable with the role's mission and knowledge summary in Phase 2
  (§1.10). Always `.kdsah-hq-role.md` (excluded); HQ never touches `CLAUDE.md`/`AGENTS.md` or any file
  git may track; the adapters make their CLI read it (P1-08, P1-09). See "Review fixes".
- **Exclude** (`.git/info/exclude`): a marked block listing every generated file (role file or
  `.kdsah-hq-role.md`, plus the adapter's own files), replaced on every start; the user's lines stay.
- **Interface (ADR 0014):** `AgentAdapter` gains `generatedFiles` (workspace-relative paths for the
  exclude block).
- `provisionWorkspace`: clone (kept across restarts) → adapter config → role file → hooks → exclude.
  The default branch comes from `.kdsah-hq/project.json`, else the clone's `origin/HEAD`.

## Known limits

- A repo whose install step rewrites `core.hooksPath` (e.g. husky's `prepare`) silences the clone's
  hooks until the next agent start re-asserts them; the other two layers (provider protection and the
  `PreToolUse` guard) still hold.

## Tests

- Policy: every refusal and the normal task push / commit; secret patterns with true and false
  positives.
- Real git in temp repos with a bare remote: the installed hooks refuse a push to the default branch,
  a force push, a branch deletion, a tag push, a wrong branch name, a commit on the default branch, a
  commit under another author, a staged secret and a `.env` file; a normal task commit gets the
  `HQ-Task` trailer and pushes; a global `core.hooksPath` does not silence the hooks.
- Workspace: role file generated, or `.kdsah-hq-role.md` + one include line (not duplicated on restart,
  invisible to `git status`); exclude block replaced, user lines kept; regenerated on every start.

## Review fixes (independent review of PR #25)

- Blocking: appending an include line to a tracked `CLAUDE.md` (`skip-worktree`) aborted merges and
  branch switches once upstream changed the file. The role is now always `.kdsah-hq-role.md`; HQ never
  touches a file git may track (ADR 0014 revised, §2.6 updated). Test: upstream adds/changes
  `CLAUDE.md`/`AGENTS.md` and the clone still pulls cleanly.
- pre-push re-checks every commit it adds to the remote (author, `HQ-Task` trailer, secrets): commits
  made by cherry-pick, am, revert or rebase can no longer slip through.
- Merge commits get the trailer below the message (MERGE_MSG without a final newline); commit-msg
  skips non-task branches instead of refusing.
- Settings found through `--git-common-dir` (linked worktrees work).
- Fail closed when a diff fails or is too large; added lines parsed by hunk state (content starting
  with `++` is scanned); only newly added secret files are refused (a tracked `.env.development` may
  be edited); more shapes (`.envrc`, `.netrc`, `.git-credentials`, `*.jks`, Slack `xapp-`); the
  `kdsah-hq:allow-secret` marker for deliberate test data.
- "fetch and merge" instead of "rebase" in the refusal; stderr written synchronously.
- Exclude block: gitignore-escaped paths, a lost end marker never drops user lines.
- Unit and scenario tests build the hook runner and fake agent first (vitest global setup).
