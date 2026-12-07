# Fix: an sbx agent's git hooks run on the host, through HQ (ADR 0072)

Status: In review · Branch: `fix/sbx-git-hooks` (on top of `fix/sbx-hook-bridge`, #100)

The review of #100 found that HQ's git hooks could not run in an sbx VM (no Node; host paths), so on a
Windows host git ran no hooks and elsewhere every commit failed.

- `packages/adapters-agent/vm/git-hook.py`: the VM client (standard library, `python3 -I`); copied into
  the clone with the hook bridge (`VM_GIT_HOOK`).
- `adapters-git` `installGitHooks({ vm })`: shims run the client with VM paths; `core.hooksPath` is the
  VM's path.
- Daemon: `POST /git-hooks/:agentId/:hook` (`hooks/git-route.ts`): sbx agents only, files mapped and
  kept inside the clone's `.git`, the runner run on the host in the clone; `provisionWorkspace` gets
  the agent's HQ address (`AgentRuntime.hqUrlFor`).
- Tests: the route with real git and the real runner (clean commit, secret refused, trailer added to the
  VM-named message file, paths outside `.git`, other agents' tokens, Lite agents, bad bodies); the
  client against a stub HQ (what it sends, refusals on every failure); the installer's VM shims.

Checks: lint, typecheck, unit, scenario.
