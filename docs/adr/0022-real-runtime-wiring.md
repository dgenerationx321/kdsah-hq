# ADR 0022: Real runtime wiring — per-agent adapter and sandbox, lazy provider accounts

Date: 2026-12-02 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-15)

## Context

Until P1-15 only the fake wiring existed (`testing/main-fake.ts`). §1.6 lets each agent of a project
use its own CLI (Claude Code or Codex) and sandbox mode (sbx or Lite), and §1.11 ties the git provider
to the project's remote and a connected account. The supervisor's runtime held one adapter and one
sandbox per project, the daemon had no way to build a wiring from its own services (accounts, network,
secrets, its bound port), and sbx sandboxes had nothing that applied grant changes or read their
blocked-request log.

## Decision

1. `AgentRuntime.adapterFor(agent)` and `AgentRuntime.sandboxFor?(agent)` replace the single adapter and
   sandbox: chosen by `agent.cli` and `agent.sandboxMode`. `AgentWiring.close?()` stops the wiring's own
   timers when the supervisor stops.
2. `startDaemon({ agents })` takes a wiring or a factory `(ctx) => AgentWiring`; the context has the
   home, registry, accounts, network service, secret store, logger and `port()` (read on use, so it is
   the bound port). `main.ts` passes `createRealWiring`; the fake wiring stays test-only.
3. **Providers** (`git/providers.ts`): a project is run by this daemon only with an `https://` remote on
   GitHub (github.com) or GitLab and a known provider kind; otherwise it is left alone (logged). The
   account is resolved on every provider call (the project's own account first, then the newest for the
   host — the same choice as the git credential helper, now shared in `accounts/select.ts`), so a token
   connected after the project is picked up; its secret is read per request. One rate budget per
   account, shared by all its projects. GitLab under a path prefix: the account's `baseUrl` prefix is
   removed from the remote path to get the project path.
4. **Agents**: `hqUrl(agent)` is `http://127.0.0.1:<port>`, or `http://host.docker.internal:<port>` in
   sbx; the session host is tmux (macOS/Linux) or node-pty (Windows) on HQ's own socket; Lite and sbx
   sandboxes per project; the gate runner stays pass-through (Phase 2 runs gates).
5. **sbx sync**: every 15 s the wiring brings each running sbx agent's sandbox rules in line with its
   live allowlist (`applyNetwork` is a diff, so an unchanged list costs only the rules read after a
   restart) and reads new blocked requests. Grants and expiries reach an sbx sandbox within that time;
   agents whose session outlived the daemon rejoin the sync through `reattach`.
6. PR polling defaults to 10 s for real providers (the rate budget is shared by every project of an
   account; ETag answers cost nothing).
7. **Setup checks** (§1.17): tmux must be 3.2 or newer (`outdated` otherwise); `gh`/`glab` are optional
   (HQ uses the APIs itself, ADR 0020/0021); a keychain check asks the OS keychain for an entry that never
   exists (no prompt) and passes on HQ's plain reason and fix. `KDSAH_HQ_KEYCHAIN_CHECK=skip` skips it —
   for sbx-only machines and for test runs, which never touch the real keychain.

## Consequences

- An agent's sbx network policy can lag a grant or expiry by up to 15 s; Lite agents follow the live
  allowlist at once (their proxy reads it per request).
- A project whose remote is SSH or local is not run by this daemon (the credential helper and the
  providers need https); the wizard asks for an https remote.
- The sbx global `deny-all` check (ADR 0019) is added once its `sbx policy ls` output is confirmed at the
  gate run; the runbook checks it by hand until then.
- Still open: OQ-14 (Claude Code's folder-trust prompt on fresh agent clones) — unattended Claude Code
  starts wait on the user's answer.

## Spec sections changed

§1.17 (prerequisites: tmux 3.2+, keychain, `gh`/`glab` optional).
