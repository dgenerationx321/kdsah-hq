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

1. **Clone.** One checks clone per project, `~/.kdsah-hq/projects/<id>/checks/`, kept between runs. The
   PR's commit is fetched by its id from the author agent's own workspace (a local path: no credentials,
   no network) and checked out detached; the commit id must equal the provider's PR head, so the author
   cannot substitute anything else. Before each run: `checkout --force` and `clean -ffdx -e node_modules`
   (dependencies are kept as a cache; the install step re-syncs them from the lockfile).
2. **Commands.** `project.json` `checks` (lint, typecheck, test, build), read from the user's checkout —
   never from the PR, so a PR cannot change what is run. A check `project.json` does not name is detected
   from the PR's `package.json` scripts of that name, run with the package manager its lockfile shows
   (`pnpm run`, `yarn run`, `npm run`). With a lockfile, the frozen install runs first (`pnpm install
--frozen-lockfile`, `yarn install --frozen-lockfile` / `--immutable`, `npm ci`). Order: install,
   lint, typecheck, test, build; the first failure stops the run. No command at all: the checks pass with
   a note saying none are configured.
3. **Process.** Each command runs through the system shell in the clone, with a minimal environment
   (PATH, HOME/USERPROFILE, temp, locale and the OS's own variables, `CI=1`) — never HQ's tokens, the
   daemon's environment or any secret. Limits: 20 minutes per command, 45 minutes per run; the whole
   process tree is killed on a timeout. Output is kept to its last 256 KB; a finding quotes the last
   6,000 characters.
4. **Flow.** The run happens outside the project's queue (it may take minutes); its result is applied in
   the queue only if the task is still in `checks` and the PR head is still the commit that was checked
   (a newer push starts a new run). One run per project at a time. A red run records `gate.failed`
   (`checks`), moves the task back to `in_progress` and sends the author a message from HQ with the
   failing command and the end of its output (≤ 4,000 characters).
5. **sbx authors.** Until OQ-21 is answered, HQ does not run an sbx agent's PR on the host: the checks
   stage passes with a note "HQ checks were not run: the author works in sbx (OQ-21)", as Phase 0's
   pass-through did; the gates and the user's merge approval still apply.

## Consequences

- Lite mode already trusts the author's code on the host (ADR 0011); running its tests there adds no new
  trust.
- Projects that are not Node-based get checks only through `project.json` until detection grows.
- The checks clone needs the author's workspace; a removed agent's PR is reported as "could not fetch".

## Spec sections changed

§2.5 (the details above), §2.6 (`checks/` clone in the project's home folder).
