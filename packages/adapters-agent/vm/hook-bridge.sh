#!/bin/sh
# The hook bridge launcher inside a sandbox (ADR 0069): Node if the image has it, else Python 3.
# A non-zero exit here makes the PreToolUse hook command block the tool (fail closed).
dir=$(dirname "$0")
if command -v node >/dev/null 2>&1; then exec node "$dir/hook-bridge.mjs" "$@"; fi
# -I: isolated mode — no script folder, user site or PYTHON* variables on the path, so nothing the agent
# writes next to the bridge or in its home is imported into the guard.
if command -v python3 >/dev/null 2>&1; then exec python3 -I "$dir/hook-bridge.py" "$@"; fi
echo "KDSah-HQ: this sandbox has neither node nor python3 for the hook bridge" >&2
exit 1
