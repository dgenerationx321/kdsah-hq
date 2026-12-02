# ADR 0019: sbx sandbox adapter (Docker Sandboxes)

Date: 2026-12-02 · Status: Accepted (verified against the docs; real runs at the gate run) · Phase plan:
docs/plans/phase-1.md (P1-12)

## Context

§1.6 makes Docker Sandboxes (sbx) the hard boundary: one microVM per agent, deny-by-default network with
the merged allowlist, secrets injected by the sbx proxy so agents never hold them. CI runners and the
development machine (Windows 10) cannot run microVMs, so the adapter is built from the sbx docs
(docs.docker.com/reference/cli/sbx, sandboxes usage, workflows/development, network rules, secrets) and
proven at the real-account gate run. Open points the docs settle or leave open:

- A sandbox reaches host services as `host.docker.internal`; the sbx proxy maps it to the host's
  `localhost`, once `localhost:<port>` is allowed. HQ keeps binding to 127.0.0.1 (CLAUDE.md).
- The workspace is mounted read-write at the same absolute path; HQ's install paths (node, the hook
  bridge, the MCP proxy) do not exist in the VM.
- `sbx run --name N [-e|--env-file] -- <agent args>` starts the agent; `sbx policy log --json` has no
  documented schema; secrets for known services can be set from stdin.

## Decision

1. One sandbox per agent, `hq-<project>-<agent>` (≤ 63 characters), `sbx create --name N <claude|codex>
<workspace>`; `stop` → `sbx stop`, `destroy` → `sbx rm` (its rules go with it).
2. Network: a per-sandbox allow rule with the agent's effective allowlist (`**` for `open`) plus
   `localhost:<daemon port>`; reconciled on every `applyNetwork` (new resources added, revoked ones
   removed). The global preset must block unmatched requests (setup check); HQ never relaxes it.
3. `SandboxHandle.wrap(command, env)`: the session host runs `sbx run --name N --env-file <owner-only
.git/kdsah-hq/sbx.env> -- <agent args>`, so the agent's environment never appears on a command line.
4. Agents in sbx reach HQ at `http://host.docker.internal:<port>` (adapters take `hqUrl(agent)`); their
   hooks run a copy of the dependency-free bridge (`.git/kdsah-hq/bin/hook-bridge.mjs`) with the VM's
   `node`; Codex uses HTTP MCP with `bearer_token_env_var = "HQ_AGENT_TOKEN"`, the token arriving in the
   env file (the VM cannot start HQ's stdio proxy). Inside the VM the agent's own token is readable by
   the agent — it carries only that agent's powers.
5. Secrets: `setSecret` maps HQ's names to sbx services (`github`, `openai`, `anthropic`) and pipes the
   value from the keychain to `sbx secret set <service> [--sandbox N]` on stdin; other secrets are
   refused until custom secrets are designed.
6. Blocked traffic: `pollBlocked` reads `sbx policy log N --json` defensively (arrays or
   `{entries|logs|items}`, host/resource/domain fields, blocked/deny verdicts) into
   `network.blocked { via: "sbx" }` events, once per agent and host per minute.
7. All sbx calls go through an injected runner (`--no-input`, 120 s timeout); contract tests pin the
   arguments; a missing binary is `PREREQUISITE_MISSING` with the install link.

## Consequences

- Git over HTTPS to GitHub relies on the sbx proxy injecting the `github` secret (inferred from the docs;
  confirmed at the gate run); GitLab and custom secrets need `sbx secret set-custom` later.
- How a Windows `C:\…` workspace appears inside the Linux VM is not documented; sbx mode on Windows is
  confirmed at the gate run.

## Spec sections changed

§1.6 (sbx: host.docker.internal, env file, bridge copy), §2.2 (`SandboxHandle.wrap`; adapters'
`hqUrl(agent)`).
