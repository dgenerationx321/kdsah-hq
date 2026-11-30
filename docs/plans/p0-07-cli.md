# P0-07 CLI commands and OS setup checks

Spec: full-project.md §1.4 (lifecycle: first run starts the daemon, later runs find it, newer CLI offers
a restart), §1.17 (CLI commands, wizard prerequisite checks, per-OS install commands), §2.3
(`GET /api/setup/checks`), §2.8 (errors with fixes). Phase plan: docs/plans/phase-0.md → P0-07 (OQ-9).
Goal: `npx kdsah-hq` starts or finds the daemon and opens (registers) the project in the current
folder; `list`, `pause`, `resume`, `stop`, `doctor` and `--port` work on macOS, Linux and Windows.
Branch: `feat/p0-cli`
Status: In review (autonomous mode)
Stopped at / next step: implemented; PR open, review + CI, then merge. Next: P0-08 local bare git provider.

## Design

**Commands** (`packages/cli`, `node:util parseArgs`, no CLI framework)

| Command                                | Behaviour                                                                                                                                                                                                                         |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kdsah-hq` (open)                      | Find or start the daemon, register/open the current folder's project, print project id and daemon URL. 409 (second clone / same remote) → TTY prompt "open existing / create new"; non-TTY → error naming `--existing` / `--new`. |
| `list`                                 | Projects with status (needs a running daemon; otherwise says so, exit 0).                                                                                                                                                         |
| `pause <project>` / `resume <project>` | By id or unique name.                                                                                                                                                                                                             |
| `stop`                                 | `POST /api/daemon/shutdown`, wait until the daemon is gone (≤ 10 s). No daemon → says so, exit 0.                                                                                                                                 |
| `doctor`                               | Runs the setup checks locally (no daemon needed), prints each with its fix; exit 1 if a required one fails.                                                                                                                       |
| `--port <n>`                           | Port for a daemon this run starts (default 7420). If one is already running elsewhere, says which port it uses.                                                                                                                   |
| `--version`, `--help`                  |                                                                                                                                                                                                                                   |

Exit codes: 0 ok, 1 failure (message + `Fix:` line), 2 usage error. Plain text, no colour or emoji.

**Starting the daemon** (`cli/src/daemon.ts`) — `discoverDaemon` (P0-05):

- `running` → version check: CLI newer → on a TTY ask "Restart the daemon now? [Y/n]" (stop + start,
  §1.4 step 3); otherwise `DAEMON_OUTDATED` with its fix.
- `unresponsive` → `DAEMON_UNRESPONSIVE`.
- `none` → spawn `node <@kdsah-hq/daemon/main> --port <n>` **detached** (survives the CLI on every OS,
  hidden window on Windows), stderr piped only until ready, then released. Poll discovery every 100 ms
  up to 15 s. If the child exits first, its own error text (e.g. `PORT_IN_USE` + fix) is shown.

**Setup checks** (`daemon/src/setup/checks.ts`, shared by `doctor` and `GET /api/setup/checks`):
machine (OS, RAM, CPUs, **suggested max agents = max(1, min(cpus − 1, floor((ramGB − 4) / 2)))**,
OQ-9), Node ≥ 22.12, git, `gh` or `glab`, tmux (macOS/Linux only; skipped on Windows), Docker sbx
(optional). Each result `{ id, label, status: ok | missing | outdated | skipped, required, version?,
explain, fix? }`; `explain` is one plain sentence per tool (§1.17); `fix` is the §1.17 command for this
OS (macOS / Windows / Ubuntu-Linux). Commands run through an injected `Exec` port (5 s timeout, no
shell), so checks are unit-tested per OS with fakes.

## Files

`packages/cli/src/{main,args,daemon,client,prompt,output}.ts`, `commands/{open,list,pause,stop,doctor}.ts`,
`bin.ts`, `version.ts`; `packages/daemon/src/setup/{checks,exec,install-commands}.ts`,
`http/routes/setup.ts`; `packages/daemon/package.json` (`./main` export);
`packages/shared/src/api.ts` (`SetupReport`); `tests/scenario/cli.test.ts`.

## Tests

- unit: argument parsing (commands, flags, usage errors → exit 2); suggested-agents formula table;
  checks with fake `Exec` on darwin/linux/win32 (missing tools give that OS's fix; tmux skipped on
  Windows; old Node → outdated); project resolution by id/name; output of `HqError` with fix.
- route: `GET /api/setup/checks` needs a token and returns the report.
- **scenario (real processes, all four CI jobs):** in a temp home and a temp git repo, `node
packages/cli/dist/bin.js` → starts a detached daemon and registers the folder; second run reuses the
  same daemon and project; `list` shows it; `pause`/`resume` change status; `stop` removes
  `daemon.json` and the process exits; `doctor` prints checks (bare Linux: `gh`/tmux missing → exit 1
  with fixes); a taken `--port` reports `PORT_IN_USE` with its fix.

## Dependencies

None new (`cli` adds a workspace dependency on `@kdsah-hq/daemon` for discovery, checks and the daemon
entry point).

## Implementation notes

- `tests/` got its own `tsconfig.json` in the solution, so scenario tests are typechecked and
  type-aware linted like the packages (output to git-ignored `.tsbuild/`).
- `ensureDaemon` reports whether it started the daemon; the "already running on another port" note
  only appears for a daemon that was already there (found by a manual `--port 0` run).
- The daemon's start error (e.g. `PORT_IN_USE` + fix) is read from its stderr until it is ready and
  shown by the CLI as-is.
- The scenario suite stops every daemon it started (`afterAll`), so CI machines are left clean.
- The browser is not opened yet: the UI arrives in Phase 3; the CLI prints the daemon URL.

## Results

Unit: 486 tests (CLI args 23, setup checks 13, + earlier). Scenario (real processes): 5 — detached
daemon start and reuse, list/pause/resume/stop, same-remote prompt without a terminal, taken port,
usage errors, doctor.
