# P1-12 sbx sandbox adapter

Spec: full-project.md §1.6 (sandbox modes), §1.7 (sbx enforcement), §1.11 (sbx credentials), §1.13;
ADR 0018, ADR 0019. sbx docs read 2026-12-02 (CLI reference, usage, workflows/development, network
rules, secrets, install, troubleshooting).
Goal: an agent in sbx mode runs in its own microVM with a deny-by-default policy of its allowlist,
reaches HQ through the sbx proxy, and gets credentials injected — never holding them.
Branch: `feat/p1-sbx`
Status: In progress (autonomous mode)
Stopped at / next step: PR #31 open; review fixes in (restart reconcile, resume prompt in base64,
blocked-log high-water mark, name hash, deny-all preset); CI, then merge.

## Design (ADR 0019)

- `sandbox/sbx/runner.ts`: injected `sbx` runner (`--no-input`, stdin for secrets, timeout).
- `sandbox/sbx/adapter.ts`: create (once) → per-sandbox allow rule (allowlist + `localhost:<port>`);
  `applyNetwork` reconciles; `wrap` → `sbx run --name N --env-file <owner-only> -- <args>`;
  `setSecret` (known services, stdin); `stop`/`destroy`; `pollBlocked` → `network.blocked { via: sbx }`.
- Adapters: `hqUrl(agent)` (host.docker.internal for sbx), bridge copy in `.git/kdsah-hq/bin/` run with
  the VM's `node`; Codex HTTP MCP with `HQ_AGENT_TOKEN` from the env file.
- Supervisor: uses `wrap` when the sandbox runs the agent; adds `HQ_AGENT_TOKEN` only there.

## Tests

- Contract tests (fake runner): create once + rules, rule reconciliation, `wrap` argv + env file (no
  token in argv; newline refused), secret over stdin + unknown refused, stop/rm, blocked-log parsing and
  dedupe, name limits.
- Adapters in sbx mode: Codex HTTP MCP entry without the token in argv; bridge copy run with `node`;
  Claude settings and MCP URL for the agent's sandbox.
- Real sbx: only at the gate run (CI cannot host microVMs).
