# Fix: sbx hooks without Node, on the VM's paths (ADR 0069)

Status: Done (PR #100, merged 2026-12-08) · Branch: `fix/sbx-hook-bridge`

Found in the user's first real sbx run (Windows): every hook in the lead's sandbox printed
`/bin/sh: node: not found`. The `claude` sbx template has no Node; on Windows the workspace is also
mounted at `/d/…`, not `D:/…`.

- `packages/adapters-agent/vm/hook-bridge.py` (Python 3 port, standard library) and `vm/hook-bridge.sh`
  (launcher: Node, else Python 3, else exit 1 → PreToolUse blocks).
- `bridge/config.ts`: `vmPath()`, `VM_BRIDGE_PY`, `VM_LAUNCHER`; `copyBridgeInto` copies all three and
  returns the runner (`sh` + launcher, VM path).
- Claude Code and Codex adapters: in sbx, the launcher and the token file by their VM paths.
- Tests: the hook bridge cases run against Node and Python 3; the sbx config tests check the launcher,
  the VM paths and the copied files.
- Checked by hand in the user's real sandbox: allow for a README read, deny for a damaged token file.

Checks: lint, typecheck, unit, scenario.
