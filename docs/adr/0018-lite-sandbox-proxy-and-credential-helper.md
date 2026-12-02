# ADR 0018: Lite sandbox — per-agent proxy and HQ's git credential helper

Date: 2026-12-02 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-11)

## Context

§1.7 says Lite agents run with an HQ-owned HTTP(S) proxy that allows only listed domains and logs the
rest; the phase plan adds "per-agent proxy credentials so logs name the agent". §1.11/§1.13 say Lite
gets a credential helper served by HQ, so no repo token sits in an environment variable or a file.
Proxy credentials would have to sit in `HTTP(S)_PROXY` in the agent's environment; the blocked-requests
log needs a home; and the sandbox needs a way to hand its session settings to the session host.

## Decision

1. **One proxy port per agent** on 127.0.0.1 instead of proxy credentials: the port names the agent in
   the log, and nothing credential-like enters the environment. The proxy tunnels CONNECT (no TLS
   interception) and forwards plain-HTTP requests only to hosts on the agent's live allowlist (read on
   every request, so grants and expiries apply at once — `applyNetwork` is a no-op for Lite); everything
   else gets 403. Bare IP addresses are refused unless the preset is `open`.
2. **`network.blocked { agentId, host, port?, via: "proxy" }`** events form the blocked-requests log
   (§1.7 visibility), at most once per agent and host per minute.
3. `SandboxHandle` gains `env?` — what the sandbox adds to the session (Lite: `HTTP(S)_PROXY`,
   `http(s)_proxy`, `NO_PROXY=127.0.0.1,localhost,::1` so HQ's hooks and Team MCP are reached directly).
   Never secrets. The supervisor creates the sandbox before the session starts and stops it with the
   agent.
4. **Git credential helper**: the clone's local `credential.helper` is reset (an empty value drops the
   user's own helpers) and set to `node git-credential.js <hqUrl> <token file>`, with
   `credential.useHttpPath`. On `get` the helper asks `POST /agent/git-credential` with the agent's own
   token; HQ answers only for the project's own HTTPS remote (host and repo path), from the project's
   GitHub/GitLab account in the keychain (`x-access-token` / `oauth2`); other repos and hosts are
   refused, a stopped agent's token too. `store` and `erase` do nothing.
5. Lite refuses `setSecret`: secrets other than the repo token need sbx.

6. **Review fixes (PR #29):**
   - Every credential HQ hands out is recorded (`credential.issued { agentId, host }`, never the token) and
     limited to 30 per agent per 10 minutes; HTTPS remotes and requests only. The helper answers
     `quit=1` on any refusal and Lite sessions get `GIT_TERMINAL_PROMPT=0`, so git never waits at a
     prompt. The guard refuses `git credential …`, credential helpers and `credential.*` config.
   - A session that outlived the daemon (tmux) still points at its old proxy port: on recovery the proxy
     reopens on the recorded port (`SandboxAdapter.reattach`); if the port is taken, the session restarts
     with a new one.
   - Proxy: the request goes to the host it was checked for (`Host` rewritten, a differing `Host`
     refused), CONNECT only to port 443, hop-by-hop headers stripped, connection limits and timeouts, at
     most 20 `network.blocked` entries per agent per minute; the sandbox's variables override the
     runtime's; a failed start stops its proxy.

## Consequences

- **Lite cannot keep the repo token from a determined agent**: code running as the user can talk git's
  credential protocol to HQ's helper and see the token. The guard, the audit trail and the rate limit
  narrow this; the defaults narrow the damage (a fine-grained token for this one repository, §1.11);
  sbx is the hard boundary.
- TLS name fronting behind an allowed host is not detected (no TLS interception, by design).

- A program that ignores proxy settings still reaches the network in Lite (stated in the UI, §1.7).
- SSH remotes do not use the helper (the user's SSH setup applies); HTTPS remotes are the default.

## Spec sections changed

§1.7 (per-agent proxy port; `network.blocked` log), §2.2 (`SandboxHandle.env`), §1.5 events
(`network.blocked`).
