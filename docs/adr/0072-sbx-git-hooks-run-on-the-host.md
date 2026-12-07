# ADR 0072: An sbx agent's git hooks run on the host, through HQ

Date: 2026-12-08 · Status: Accepted · Follows ADR 0069 (sbx hooks without Node) · ADR 0014 (git hooks)

## Context

HQ's git hooks (pre-commit, commit-msg and pre-push: branch, author, `HQ-Task` trailer, secret scan,
pushes; §2.6, ADR 0014) are `#!/bin/sh` shims that run a Node runner by its host path, and
`core.hooksPath` is a host path. In an sbx VM there is no Node, and on a Windows host the paths do not
exist (`/d/…` in the VM), so git either ran no hooks or every commit failed. Porting the runner to
Python would put a second copy of the secret scan and the push rules in the product; they would drift.

## Decision

1. For an sbx agent the shims run a small client in the VM, `python3 -I .git/kdsah-hq/bin/git-hook.py
<hqUrl> <agentId> <token file> <hook> "$@"`, and `core.hooksPath` is the VM's path of the clone's
   hooks folder. The client sends `POST /git-hooks/:agentId/:hook` with git's arguments, pre-push's
   stdin and the git variables the checks read (`GIT_INDEX_FILE`, the author and committer identity),
   with the agent's own token, and exits with HQ's answer. Any failure (HQ down, a refusal, a damaged
   token file, a bad answer, ten minutes passed) refuses: nothing is let through unchecked.
2. HQ runs the same Node runner on the host, in that agent's clone (the folder comes from HQ, never the
   request; the clone is the same folder, mounted into the VM). Identity from the token; only agents
   whose sandbox mode is sbx may call it. Paths the request names (the commit message file, the
   temporary index) are mapped from VM form (`hostPathFromVm`) and must really lie inside the clone's
   `.git`; `GIT_DIR`, `GIT_WORK_TREE` and friends never reach the runner. The body is validated with
   zod (strict: unknown variables are refused). The runner's exit code and message (at most 64 KB) are
   the answer.
3. Lite agents keep their local shims (Node is there); nothing changes for them.

## Consequences

- One implementation of the git rules for both modes, tested once; the VM needs only Python 3, which
  the hook bridge already relies on (ADR 0069).
- A commit or push in the VM waits for one local HTTP round trip plus the runner, as before plus a
  little.
- HQ's own git commands in an sbx agent's clone on a Windows host see a `core.hooksPath` of `/d/…`;
  HQ does not commit or push there, so no hook is missed.
