# ADR 0029: HQ checks runner — where, what and how long

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-10)

## Context

§1.9 and §2.5 put HQ's own checks (lint, typecheck, test, build) between a PR and its gates: red goes
back to the author with the output, so no gate tokens are spent on a broken PR. The P2-10 task says
"HQ's own clone at the PR head runs the project's checks (from `project.json`, or detected); bounded time
and output". Open: where the clone gets the PR's commit, which commands run when `project.json` names
none, how dependencies get installed, the limits, how the author hears about a failure, and how a
minutes-long test run fits the per-project queue. Running a PR's code means running agent-written code;
§1.6 makes sbx the hard boundary for untrusted work, so checks for an sbx agent's PR must not run on the
host — and how to run them inside a sandbox is not settled (OQ-21).

## Decision

1. **Clone.** One checks clone per project, `~/.kdsah-hq/projects/<id>/checks/`. Each run creates a fresh
   `.git` there (so hooks or config a previous run's code wrote never run), fetches the PR's commit by
   its id from the author agent's own workspace (a local path: no credentials, no network), checks it out
   detached and removes every other untracked file. The commit id must be present, so the author cannot
   substitute anything else. Dependency folders (`node_modules`) survive only when the previous run
   passed with the very same lockfile; otherwise — a failed run, a changed or missing lockfile — they are
   removed, because earlier code may have touched them and a red PR could look green.
2. **Commands.** `project.json` `checks` (lint, typecheck, test, build), read from the user's checkout —
   never from the PR, so a PR cannot change those commands. A check `project.json` does not name is
   detected from the PR's `package.json` scripts of that name, run with the package manager its lockfile
   shows (`pnpm run`, `yarn run`, `npm run`). With a lockfile in the PR, its frozen install runs first
   (`pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile` / `--immutable`, `npm ci`) — the
   PR chooses its dependencies and their install scripts, the same trust as running its tests. Order:
   install, lint, typecheck, test, build; the first failure stops the run. No command at all: the checks
   pass with a note saying none are configured.
3. **Process.** Each command runs through the system shell in the clone, with a minimal environment
   (PATH, HOME/USERPROFILE, temp, locale and the OS's own variables, `CI=1`) — never HQ's tokens, the
   daemon's environment or proxy settings: no secret is in a check's environment (files under the user's
   home stay readable: Lite mode's trust, ADR 0011). Limits: 20 minutes per command, 45 minutes per run
   (the checkout included); the whole process tree is killed on a timeout, and HQ stops waiting 2 s after
   the command exits even if something it started in the background still holds its output. Output is
   kept to its last 256 KB; a finding quotes the last 6,000 characters.
4. **Flow.** The run happens outside the project's queue (it may take minutes); its result is applied in
   the queue only if the task is still in `checks` and the PR head is still the commit that was checked.
   A newer push aborts the run for the older head; stopping the project or HQ aborts every run. One run per
   project at a time. A red run (a command exits non-zero or times out) records `gate.failed`
   (`checks`), moves the task back to `in_progress` and sends the author a message from HQ with the
   failing check and the end of its output (≤ 4,000 characters). When HQ itself cannot run the checks (the
   author gone, git or the clone failing, a crash) nothing is recorded — it is not the PR's fault — and
   the run is retried with a back-off of up to 10 minutes; a notice for the user comes with the Phase 3
   Inbox.
5. **sbx authors.** Until OQ-21 is answered, HQ does not run an sbx agent's PR on the host: the checks
   stage passes with a note "HQ checks were not run: the author works in sbx (OQ-21)", as Phase 0's
   pass-through did; the gates and the user's merge approval still apply. The mode is the task's current
   assignee's; a Lite agent that continues a lost sbx agent's branch runs those commits itself anyway.

## Consequences

- Lite mode already trusts the author's code on the host (ADR 0011); running its tests there adds no new
  trust.
- Projects that are not Node-based get checks only through `project.json` until detection grows.
- On Windows a process a check started in the background and left running after its shell exited is not
  killed (it is no longer in the shell's process tree); HQ stops waiting for it, and the next run's fresh
  clone does not depend on it. On POSIX the command's process group is killed when it exits.
- The checks clone fetches only the PR head (depth 1), so a large history is never copied per run.
- The checks clone needs the author's workspace; a removed agent's PR is reported as "could not fetch".

## Spec sections changed

§2.5 (the details above), §2.6 (`checks/` clone in the project's home folder).
