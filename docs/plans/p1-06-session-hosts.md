# P1-06 tmux and node-pty session hosts, headless buffers

Spec: full-project.md §1.6 (session host, waking an idle agent), §1.16 (terminals backed by
server-side `@xterm/headless` buffers), §1.20 (terminals row), §2.2 (`SessionHost`), §2.3 (WS
`sub-term` / `unsub-term` / `term`); ADR 0012.
Goal: real agents run in a terminal session — surviving a daemon restart on macOS/Linux — and the UI
can open any agent's terminal with its recent history at once.
Branch: `feat/p1-session-hosts`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI (tmux cases run on Ubuntu/macOS only); then P1-07.

## Design

All session hosts live in `adapters-agent/src/session/`; the daemon owns the terminal mirrors.

- **Shared pieces** (`session/`): `agentEnvironment` (moved from the fake host: only PATH, home, temp,
  Windows system paths and locale reach an agent, plus explicit extras); `assertWakeNudge` (`write()`
  accepts only `WAKE_NUDGE`, anything else is `VALIDATION_FAILED`); `tailFile` (follows a log file by
  offset with a UTF-8 decoder; shared with the fake host); `readTail` (last N bytes, cut at a line
  start); `waitForExit` (SIGTERM tree → 3 s → SIGKILL tree → 10 s → error).
- **`createTmuxSessionHost`** (macOS/Linux):
  - one tmux server per HQ home on its own socket (`~/.kdsah-hq/tmux.sock`; if that path is longer
    than a Unix socket allows, a `-L kdsah-<hash>` named socket), so the user's own tmux is never
    touched;
  - every tmux client is spawned with the clean agent environment, so the server (and every pane) never
    inherits the daemon's environment; `update-environment` is emptied; extras go in with `-e`;
  - session name `<prefix>-<agentId>` (prefix = project id) — exact-match targets (`=name`);
  - `start`: `new-session -d -x 200 -y 50 -c <cwd> -e … 'exec <quoted cmd>'` chained with
    `pipe-pane -o 'cat >> <log>'` in the same tmux invocation, so no output is lost before the pipe
    is attached; the log is truncated on every start; a running session → `CONFLICT`;
  - `isAlive`: `has-session -t =name`; `kill`: pane pid → kill its process tree (`waitForExit`), then
    `kill-session`; `write`: `send-keys -l <nudge>` + `Enter`;
  - survives a daemon restart (a new host on the same socket sees the same sessions).
- **`createPtySessionHost`** (Windows; also works on macOS/Linux for tests): `@lydell/node-pty`
  loaded lazily; one pty per agent (200×50, `xterm-256color`), output appended to the agent's log and
  sent to listeners; `kill` ends the tree (`taskkill /T /F` on Windows) and waits for the pty's exit;
  `write` sends the nudge + `\r`. Sessions die with the daemon (`survivesRestart: false`): the
  supervisor ends them on daemon stop, and the project snapshot says so.
- **`createDefaultSessionHost`**: tmux on macOS/Linux (missing tmux → `PREREQUISITE_MISSING` with the
  install command), pty on Windows. Wired into real agents in P1-15.
- **Interface (ADR 0012):** `SessionHost` gains `kind` (`tmux | pty | process`), `survivesRestart` and
  `recentOutput(agentId, maxBytes)` (tail of the session log: seeds a mirror after a daemon restart).
- **Terminal mirrors** (`daemon/src/terminals/`): one `@xterm/headless` terminal (200×50, 1 000 lines
  of scrollback) per running agent, fed from `onOutput` from the moment the session starts (or, after
  a restart, seeded from `recentOutput` when first needed); `@xterm/addon-serialize` turns it into the
  first `term` message. Mirrors are dropped when the project closes.
- **WebSocket:** `sub-term` checks the agent belongs to the socket's project, sends the serialized
  buffer, then live chunks coalesced every ~50 ms; `unsub-term` stops; at most 16 subscriptions per
  socket; closing the socket ends them all. Projects without agent wiring ignore `sub-term`.
- **Snapshot:** `ProjectSnapshot.sessions: { kind, survivesRestart } | null` — the UI shows
  "agents stop with the daemon" on Windows (§1.6).

## Dependencies (pinned, licences checked)

- `@lydell/node-pty` 1.2.0-beta.18 (MIT): the maintained fork with prebuilt binaries for every OS
  (no compiler on the bare Linux job, §1.19); npm's `latest` tag points at it; published 2026-10-24.
- `@xterm/headless` 6.0.0 and `@xterm/addon-serialize` 0.14.0 (MIT): the headless buffer and its
  serializer from the xterm.js project.

## Tests

- One contract suite (`session/contract.ts`) run against every host that can run here: fake (all OS),
  pty (all OS), tmux (where tmux exists; CI installs it on Ubuntu, and the manual `macos` workflow on macOS (ADR 0013); skipped with the reason on
  Windows and bare Linux). It proves: start → alive → output arrives; a second start → `CONFLICT`;
  only the allowed environment reaches the agent (a daemon variable does not); `write` refuses any
  text but the nudge and delivers the nudge to the program's input (tmux/pty); `kill` ends the agent
  and the process it spawned; `recentOutput` returns the tail; a new host instance sees the session
  alive exactly when `survivesRestart`.
- Unit: tmux argument building and shell quoting (fake runner), socket-path fallback, `readTail`.
- Daemon: mirror seeding and serialization; WS `sub-term` → history then live data, wrong project
  refused, unsubscribe stops data, subscription cap.

## Review fixes (independent review of PR #23)

- tmux runs with `-f /dev/null` (the user's `~/.tmux.conf`, plugins and hooks never load) and fixes
  `default-shell /bin/sh` and `remain-on-exit off`; `#` in the folder and log path is escaped for tmux
  formats; tmux ≥ 3.2 is checked once (`PREREQUISITE_MISSING` with the fix).
- Each tmux session gets a new log file; `tailFile` follows a replaced file (new inode) from its start,
  reads at most 1 MiB per poll and reports failures instead of throwing from its timer.
- Mirrors write the seed and the queued chunks synchronously, deliver live chunks from xterm write
  callbacks (history and live data never overlap or leave a gap), and drop mirrors of ended sessions
  nobody watches (on unsubscribe and every minute).
- WS: a subscription entry per `sub-term`, so unsub + sub while pending never leaks a listener;
  own-property agent check; node-pty log opened synchronously; env keys copied once on Windows;
  `LC_CTYPE` allowed; non-surviving sessions killed in parallel at shutdown.
- Contract suite: the ready line must arrive through `onOutput`; a restarted session's first output
  reaches an existing listener.

## Known limits (follow-ups)

- A session's log is replaced on each start but not capped within one long session; a size cap or
  rotation belongs with the watchdog work (§1.12).
- Under a launchd-started daemon, PATH may not include Homebrew; resolving the tmux binary once at
  start belongs to the real-agent wiring (P1-15).
