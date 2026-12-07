# ADR 0019: sbx sandbox adapter (Docker Sandboxes)

Date: 2026-12-02 · Status: Accepted (verified against the docs; revised after the independent review of
PR #31; real runs at the gate run) · Phase plan:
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

1. One sandbox per agent, `hq-<project>-<agent>` (≤ 63 characters; a name that had to be changed or
   shortened ends in a short hash of the real ids, so two agents never share a sandbox), `sbx create --name N <claude|codex>
<workspace>`; `stop` → `sbx stop`, `destroy` → `sbx rm` (its rules go with it).
2. Network: a per-sandbox allow rule with the agent's effective allowlist (`**` for `open`) plus
   `localhost:<daemon port>`; reconciled on every `applyNetwork` (new resources added, revoked ones
   removed). The sandbox outlives the daemon, so the first reconcile after a start reads the rules HQ
   added (`sbx policy ls N --json --type network --decision allow --created-via added`) and removes any
   that are no longer wanted; an unreadable answer stops the agent from starting (fail closed).
   **Global preset:** `sbx policy init deny-all`. `balanced` allows typical development traffic for every
   sandbox, which would widen each agent past its own allowlist, so HQ's setup check requires a global
   policy that allows nothing on its own; HQ never relaxes it.
3. `SandboxHandle.wrap(command, env)`: the session host runs `sbx run --name N --env-file <owner-only
.git/kdsah-hq/sbx.env> -- <agent args>` (the binary HQ was configured with), so the agent's environment
   never appears on a command line. The file holds one line per variable: the resume prompt goes in as
   `HQ_RESUME_PROMPT_B64` and the hook bridge decodes it.
4. Agents in sbx reach HQ at `http://host.docker.internal:<port>` (adapters take `hqUrl(agent)`); their
   hooks run a copy of the dependency-free bridge (`.git/kdsah-hq/bin/hook-bridge.mjs`) with the VM's
   `node` (amended by ADR 0069: a launcher runs Node or a Python 3 port, on the VM's paths); Codex uses HTTP MCP with `bearer_token_env_var = "HQ_AGENT_TOKEN"`, the token arriving in the
   env file (the VM cannot start HQ's stdio proxy). Inside the VM the agent's own token is readable by
   the agent — it carries only that agent's powers. Only Codex agents get it in the env file; Claude Code
   reads it from its MCP config.
5. Secrets: `setSecret` maps HQ's names to sbx services (`github`, `openai`, `anthropic`) and pipes the
   value from the keychain to `sbx secret set <service> [--sandbox N]` on stdin; other secrets are
   refused until custom secrets are designed.
6. Blocked traffic: `pollBlocked` reads `sbx policy log N --json` defensively (arrays or
   `{entries|logs|items}`, host/resource/domain fields, blocked/deny verdicts) into
   `network.blocked { via: "sbx" }` events. The log keeps its whole history and sums requests per host,
   so HQ remembers each host's count (a baseline is read when the sandbox is set up, before the session
   starts) and records a host only when its count grows; at most 1,000 hosts are remembered per agent.
7. All sbx calls go through an injected runner (`--no-input`, 120 s timeout); contract tests pin the
   arguments; a missing binary is `PREREQUISITE_MISSING` with the install link.

## Consequences

- Git over HTTPS to GitHub relies on the sbx proxy injecting the `github` secret (inferred from the docs;
  confirmed at the gate run); GitLab and custom secrets need `sbx secret set-custom` later.
- `--created-via added` (rules HQ added) is listed in the docs without its values; if sbx refuses it, HQ
  lists all allow rules of the sandbox instead. Confirmed at the gate run. After a restart with the
  session still running, the first log read is a baseline (no events).
- How a Windows `C:\…` workspace appears inside the Linux VM is not documented; sbx mode on Windows is
  confirmed at the gate run.

## Spec sections changed

§1.6 (sbx: host.docker.internal, env file, bridge copy), §1.7 (sbx rule reconciliation), §1.13 (the
agent's own HQ token in the VM), §1.16 (`sbx policy init deny-all`), §2.2 (`SandboxHandle.wrap`;
adapters' `hqUrl(agent)`).
