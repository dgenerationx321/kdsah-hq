# ADR 0022: Real runtime wiring — per-agent adapter and sandbox, lazy provider accounts

Date: 2026-12-02 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-15)

## Context

Until P1-15 only the fake wiring existed (`testing/main-fake.ts`). §1.6 lets each agent of a project use
its own CLI (Claude Code or Codex) and sandbox mode (sbx or Lite), and §1.11 ties the git provider to the
project's remote and a connected account. The supervisor's runtime held one adapter and one sandbox per
project, the daemon had no way to build a wiring from its own services (accounts, network, secrets, its
bound port), and sbx sandboxes had nothing that applied grant changes or read their blocked-request log.

## Decision

1. `AgentRuntime.adapterFor(agent)` and `AgentRuntime.sandboxFor?(agent)` replace the single adapter and
   sandbox: chosen by `agent.cli` and `agent.sandboxMode`. `AgentWiring.close?()` stops the wiring's own
   timers (and waits for a pass in flight) when the supervisor stops. A project the wiring cannot run is
   asked again on each lookup, so a remote or account fixed later needs no restart.
2. `startDaemon({ agents })` takes a wiring or a factory `(ctx) => AgentWiring`; the context has the
   home, registry, accounts, network service, secret store, logger and `port()` (read on use, so it is
   the bound port). `main.ts` passes `createRealWiring`; the fake wiring stays test-only.
3. **Remotes**: agents clone and push over https with HQ's credential helper (ADR 0018), so a project's
   remote is used in its https form: an https remote as it is, an SSH remote on GitHub or GitLab
   (`git@host:path`, `ssh://…`) as `https://host/path` — for the providers, the agents' clone URL and the
   credential helper's same-repository check alike. Plain http and local paths are not run by this daemon
   (logged once). An SSH remote of a GitLab under a path prefix needs its https remote instead.
4. **Providers** (`git/providers.ts`): the account is resolved on every provider call among accounts of
   the project's provider (the project's own first, then the newest for the host — the same choice as the
   credential helper, shared in `accounts/select.ts`), so a token connected after the project is picked
   up; its secret is read per request. One rate budget per account, shared by all its projects. GitLab
   under a path prefix: the account's `baseUrl` prefix is removed from the remote path.
5. **Agents**: `hqUrl(agent)` is `http://127.0.0.1:<port>`, or `http://host.docker.internal:<port>` in
   sbx; the session host is tmux (macOS/Linux) or node-pty (Windows) on HQ's own socket; Lite and sbx
   sandboxes per project; the gate runner stays pass-through (Phase 2 runs gates).
6. **sbx sync**: every 15 s each running sbx agent's sandbox rules are brought in line with its live
   allowlist (`applyNetwork` is a diff) and new blocked requests are read; up to four agents at a time,
   so one hung sbx call does not hold up the rest. Per agent, sync, create, stop and destroy run one
   after another, so a pass never lands on a sandbox stopped or removed meanwhile. Sessions that outlived
   the daemon rejoin through `reattach` — unless HQ now listens on another port than the one recorded at
   create (`.git/kdsah-hq/sbx-hq-port`), when the agent restarts with a config that reaches HQ.
7. **Claude Code folder trust (OQ-14, decided by the user 2026-12-02)**: when HQ writes a local Claude
   Code agent's config it marks that workspace trusted in Claude Code's own config
   (`$CLAUDE_CONFIG_DIR/.claude.json` or `~/.claude.json`, `projects[<path>].hasTrustDialogAccepted`;
   forward slashes on Windows), and `AgentAdapter.removeConfig` removes the entry when the agent is
   removed. Only that folder's entry changes; the change goes to a temp file next to the real file (a
   symlinked config stays a link; the file's mode is kept) and replaces it only if the file still reads
   exactly as HQ read it, else HQ reads it again (a busy file on Windows too); the temp file never stays
   behind; a file HQ cannot read is never overwritten (plain error, answer the prompt once in the agent's
   terminal). Not in sbx: Claude Code runs in the VM with its own config.
8. PR polling defaults to 10 s for real providers (the rate budget is shared by every project of an
   account; ETag answers cost nothing).
9. **Setup checks** (§1.17): tmux must be 3.2 or newer (`outdated` otherwise); `gh`/`glab` are optional
   (HQ uses the APIs itself, ADR 0020/0021); a keychain check asks the OS keychain for an entry that
   never exists (no prompt) and passes on HQ's plain reason and fix. `KDSAH_HQ_KEYCHAIN_CHECK=skip` skips
   it — for sbx-only machines and for test runs, which never touch the real keychain.

## Consequences

- An agent's sbx network policy can lag a grant or expiry by up to 15 s; Lite agents follow the live
  allowlist at once (their proxy reads it per request).
- The sbx global `deny-all` check (ADR 0019) is added once its `sbx policy ls` output is confirmed at the
  gate run; the runbook checks it by hand until then.
- Agent removal (Phase 2/3) calls `removeConfig`; until then trust entries stay for agents that exist.
- Claude Code's trust key format on Windows is confirmed at the gate run.

## Spec sections changed

§1.17 (prerequisites: tmux 3.2+, keychain, `gh`/`glab` optional), §1.6 (Claude Code folder trust, OQ-14),
§2.2 (`AgentAdapter.removeConfig?`).
