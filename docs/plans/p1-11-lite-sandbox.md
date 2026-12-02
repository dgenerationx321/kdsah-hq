# P1-11 Lite sandbox: proxy, credential helper, denylist

Spec: full-project.md §1.6 (sandbox modes), §1.7 (Lite enforcement, visibility), §1.11 (credentials),
§1.13; ADR 0009 (command denylist in the guard), ADR 0017, ADR 0018.
Goal: a Lite agent reaches only its allowlist through HQ's proxy, refused requests are logged, and git
pushes use the project's token through HQ's credential helper — never a token in env or files.
Branch: `feat/p1-lite`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-12.

## Design (ADR 0018)

- `sandbox/lite/proxy.ts`: per-agent HTTP proxy on 127.0.0.1 (CONNECT tunnel, plain-HTTP forward),
  live allowlist, 403 + `onBlocked` for the rest; `hostAllowed`, `parseAuthority`.
- `sandbox/lite/adapter.ts` (`SandboxAdapter`, mode `lite`): `create` starts the proxy, installs HQ's
  credential helper in the clone, returns `env` (proxy variables, `NO_PROXY` for HQ); `stop`/`destroy`
  close the proxy; `applyNetwork` no-op (live reads); `setSecret` refused.
- `network.blocked` event (deduped per agent and host per minute).
- `POST /agent/git-credential` (agent token): own HTTPS remote only, project account from the keychain.
- `adapters-agent` `git-credential` bin: git's credential protocol → HQ.
- Supervisor: `AgentRuntime.sandbox`; `create` before the session (its env merged), `stop` on reset.
- The command denylist for Lite is the PreToolUse guard's (ADR 0009); the Lite warning is the agent
  row's `sandboxMode` (UI, Phase 3).

## Tests

- Proxy with local HTTP servers: plain HTTP allowed / refused + logged; CONNECT tunnel allowed /
  refused; host rules (subdomains, IPs, `*`); CONNECT authority parsing.
- Credential route: own repo only, no account → 404, other repo/host → 403, unknown or stopped token →
  401; the helper through git's credential protocol.
- Lite sandbox: session env, git helper reset + HQ's helper, blocked log once a minute, `setSecret`
  refused.

## Review fixes (independent review of PR #29)

- Blocking: the repo token through git's credential protocol — the guard refuses `git credential` and
  `credential.*` config; `credential.issued` audit events; 30 per agent per 10 minutes; HTTPS only;
  residual risk stated in ADR 0018 and §1.13.
- Blocking: sessions that outlive the daemon keep their proxy port — `reattach` reopens it on recovery,
  else the session restarts.
- Proxy: honest `Host`, CONNECT 443 only, hop-by-hop stripped, limits and timeouts, per-agent log cap;
  sandbox env wins; a failed start stops the proxy; helper `quit=1` and `GIT_TERMINAL_PROMPT=0`.
- Tests: real `git credential fill` through the installed helper (also on Windows), reattach, Host
  mismatch, CONNECT 80, port reuse, protocol, audit and limit, guard regressions.
