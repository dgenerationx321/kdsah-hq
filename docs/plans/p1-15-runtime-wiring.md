# P1-15 Daemon wiring: real runtimes per project, setup checks

Spec: full-project.md §1.6 (agent runtime: CLI and sandbox per agent, session hosts), §1.7 (sbx policy
follows grants and expiry), §1.11 (providers from the remote and a connected account), §1.17 (setup
checks, `kdsah-hq doctor`); ADR 0012, 0018, 0019, 0020, 0021, 0022.
Goal: `main.ts` runs real agents — Claude Code or Codex, in Lite or sbx — against the project's real
GitHub or GitLab repository; `doctor` shows every prerequisite.
Branch: `feat/p1-runtime-wiring`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-16. OQ-14 waits on the user.

## Design (ADR 0022)

- Supervisor: `adapterFor(agent)`, `sandboxFor?(agent)`; `AgentWiring.close?()`.
- `startDaemon({ agents })`: a wiring or a factory with the daemon's services and bound port.
- `git/providers.ts`: `repoLocation`, `createProviderFactory` (lazy account per call, one budget per
  account, GitLab path prefix); `accounts/select.ts` shared with the git credential route.
- `agents/real-wiring.ts`: providers, session host per OS, Claude Code and Codex adapters with
  `hqUrl(agent)`, Lite and sbx sandboxes, the sbx sync timer, pass-through gates.
- Setup checks: tmux ≥ 3.2, `gh`/`glab` optional, keychain probe (skippable).

## Not in this task

- `Stop` → usage from `transcript_path` and `Notification` → auth / rate-limit handling: cost tracking
  and the watchdog are Phase 2 (§3 of the phase plan keeps them out); the adapters' parsers exist.
- OQ-14 (Claude Code folder trust): asked; built once the user decides.
- sbx `deny-all` setup check: after its output is confirmed at the gate run (ADR 0022).

## Tests

- Providers: https-only location; account found per call; GitLab path prefix; budget shared per account.
- Wiring: unwired project; adapter by CLI, sandbox by mode, session host per OS; sbx sync follows
  created agents, stops with them, resumes after `reattach`, ends on `close`.
- Daemon: the factory gets the daemon's services and bound port; `close` on stop.
- Setup checks: tmux too old, `gh`/`glab` optional, keychain failure and success; scenario `doctor`
  runs with the keychain check skipped.
