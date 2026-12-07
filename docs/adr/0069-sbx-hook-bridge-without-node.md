# ADR 0069: The sbx hook bridge runs without Node, on the VM's own paths

Date: 2026-12-07 · Status: Accepted · Amends ADR 0019 (point 5) · Found in the user's first real sbx run
(Windows, Docker Sandboxes v0.55, the `claude` agent template)

## Context

ADR 0019 assumed two things about the sbx VM that the first real run disproved:

1. **Node is there.** The hooks ran `node .git/kdsah-hq/bin/hook-bridge.mjs …`. The `claude` template
   (Docker Hardened Images, Debian) has no `node`; Claude Code is a native binary. It has `sh`, `curl`
   and `python3` (3.14). Every hook printed `node: not found`: SessionStart gave the agent no role,
   and PreToolUse failed closed (exit 2, ADR 0015), so the agent could run no tool at all.
2. **The workspace is mounted at the same path.** True on macOS and Linux. On Windows a folder
   `D:\hq-home\…` is mounted at `/d/hq-home/…`, so the bridge and token paths in the hook command
   (`D:/hq-home/…`) do not exist in the VM.

HQ is reached from the VM through the sandbox's HTTP proxy (`HTTP_PROXY`, `NO_PROXY`): measured,
`http://host.docker.internal:<port>` answers through the proxy and is refused directly.

## Decision

1. In sbx, the hook command runs a launcher, `sh .git/kdsah-hq/bin/hook-bridge.sh <args>`, which runs
   the Node bridge if the image has `node`, else a Python 3 port (`hook-bridge.py`, standard library
   only), else exits 1, which the PreToolUse command turns into exit 2 (block), as before.
2. The Python port keeps the Node bridge's contract exactly: the same arguments, token file, agent id
   and URL checks, payload without `tool_response`, fail-closed PreToolUse, silent other hooks, role and
   resume prompt on SessionStart. It honours the sandbox's proxy settings, as Node does in the VM
   (`NODE_USE_ENV_PROXY`). The unit tests run the same cases against both bridges (the Python run is
   skipped only where no Python 3 exists, the bare-Linux CI image).
3. Paths given to the VM go through `vmPath()`: on a Windows host `D:\a\b` becomes `/d/a/b`; elsewhere
   unchanged. The bridge, the launcher and the token file in both adapters (Claude Code and Codex) use it.
4. The files live in `packages/adapters-agent/vm/` (shipped with the package) and are copied into the
   clone's git dir when the agent's config is written, as the Node copy was.

## Consequences

- sbx agents get their role and HQ's guard on every OS. Checked in the real VM: the guard answered
  `allow` for a read of README.md, and a damaged token file gave `deny`.
- A template with neither Node nor Python 3 still fails closed, with a plain message in the terminal.
- The Python port is a second copy of a security-relevant file: any change to the bridge's contract
  changes both, and the shared tests keep them equal.
