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
4. The guard judges an sbx agent's paths where they lead on the host: `hostPathFromVm()` (the inverse,
   `/d/a/b` → `D:`) is applied to the hook's `cwd` and to the files a Read/Write names before they
   are resolved; VM-only paths (`/tmp`) and relative ones are left as they are. Checked: a write in the
   agent's task is allowed, outside its files or in HQ's home is refused.
5. The Python bridge runs isolated (`python3 -I`: no script folder, user site or `PYTHON*` variables on
   its path), has a total 30 s deadline (a timer that denies and exits, as Node's `AbortSignal.timeout`),
   escapes non-ASCII JSON, and never loses the role to a damaged resume value. The copies written into
   the workspace are always LF (a CRLF launcher is a syntax error in the VM's `sh`).
6. The files live in `packages/adapters-agent/vm/` (shipped with the package) and are copied into the
   clone's git dir when the agent's config is written, as the Node copy was.

## Not solved here (follow-ups)

- **Git hooks in the VM.** HQ's git hooks (`core.hooksPath`) point at host paths and run with Node: on a
  Windows host the folder does not exist in the VM, so git runs no hooks; on macOS and Linux the shims
  fail (no Node), which blocks commits. The guard and the server-side checks still apply, but the git
  layer needs the same treatment (VM paths and a runner without Node). Until then sbx agents are not
  ready for real work; Lite is.
- **A Node without the proxy.** The launcher prefers Node when the image has one; a Node that does not
  honour the proxy variables would fail closed on every tool. No current template has Node.

## Consequences

- sbx agents get their role and HQ's guard on every OS. Checked in the real VM: the guard answered
  `allow` for a read of README.md, and a damaged token file gave `deny`.
- A template with neither Node nor Python 3 still fails closed, with a plain message in the terminal.
- The Python port is a second copy of a security-relevant file: any change to the bridge's contract
  changes both, and the shared tests keep them equal.
