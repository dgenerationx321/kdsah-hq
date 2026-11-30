# P0-05 Daemon lifecycle, daemon.json, logging, global.db

Spec: full-project.md §1.3 (one daemon per machine, 127.0.0.1:7420), §1.4 (lifecycle, `daemon.json`,
`~/.kdsah-hq` layout), §1.5 (`global.db`), §1.13 (local UI hijack), §2.3 (API, tokens), §2.8 (errors,
pino logging with redaction, daily rotation). Phase plan: docs/plans/phase-0.md → P0-05.
Goal: a daemon that starts once per machine, binds only to 127.0.0.1, advertises itself through
`daemon.json`, refuses a second instance, cleans up stale state, shuts down cleanly on every OS, logs
JSON lines with secrets redacted and rotates them daily, and owns `global.db`.
Branch: `feat/p0-daemon-lifecycle`
Status: In review (autonomous mode)
Stopped at / next step: implemented; PR open, review + CI, then merge. Next: P0-06 project registry + API.

## Design

**Home layout** (`home.ts`) — `resolveHome(env)` → `~/.kdsah-hq` or `KDSAH_HQ_HOME` (tests); paths for
`daemon.json`, `daemon.lock`, `global.db`, `logs/`, `projects/<id>/{project.db,logs,agents}` (§1.4).
Created with mode 0700 on POSIX.

**Single instance**

- `daemon.lock` is created with `open(..., "wx")` (atomic) holding the pid, before anything binds. Two
  simultaneous starts on any ports → exactly one wins.
- A lock whose pid is dead is stale and removed. A lock whose pid is alive: if `daemon.json` exists and
  the authenticated ping answers → `HqError('DAEMON_ALREADY_RUNNING')`; if the lock is younger than 30 s
  → `DAEMON_STARTING`; otherwise (pid reused by another program after a crash) → stale.
- `daemon.json` (`shared` schema) is written atomically (temp file + rename, mode 0600) **after**
  `listen` succeeds, and removed on clean shutdown only if it still names this pid.

**Tokens** — 32 random bytes, base64url. `localToken` (in `daemon.json`, for the CLI) and
`browserToken` (memory only; delivery to the browser is designed with the UI) both rotate on every
start (§1.6). Compared in constant time.

**HTTP server** (Fastify 5; P0-06 adds the remaining routes)

- Listens on `127.0.0.1` only; `EADDRINUSE` → `HqError('PORT_IN_USE', fix: '--port 8420')`.
- **Host header check:** requests whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` get 403.
  Binding to loopback does not stop DNS rebinding from a web page; this does (§1.13 "local UI hijack").
- `/api/*` needs `Authorization: Bearer <token>` (local or browser token) → otherwise 401.
- Errors: `HqError` → `{ code, message, fix? }` with a status per code; anything else → 500
  `INTERNAL` with a generic message; stack traces only in logs (§2.8).
- `GET /api/projects` (§2.3) lists `global.db` projects; it doubles as the discovery ping, so no extra
  health route is needed.
- **`POST /api/daemon/shutdown`** (local token only) — new route, **ADR 0004**. `npx kdsah-hq stop`
  needs a graceful stop on every OS; Windows has no SIGTERM (`process.kill` there is a hard kill that
  skips cleanup).

**Shutdown** — `stop()` is idempotent: stop accepting, close the server, close databases, remove
`daemon.json` and the lock, flush logs. Triggered by the shutdown route, SIGINT/SIGTERM (POSIX), or the
caller. A hard kill (gate scenario) leaves stale files that the next start cleans up.

**Discovery and versions** (`lifecycle/discover.ts`, `version.ts`) for the CLI (P0-07):
`discoverDaemon(home)` → `running` (with info) | `none` (stale files removed); `checkVersion(daemon,
cli)` → `DAEMON_OUTDATED` with fix `npx kdsah-hq stop` when the CLI is newer.

**Logging** (`log/`) — pino 10, JSON lines.

- `DailyFileStream`: writes `<dir>/<name>-YYYY-MM-DD.log`, switches file when the date changes
  (clock port), deletes files older than 14 days.
- Redaction, two layers: pino `redact` paths (`*.token`, `*.localToken`, `*.browserToken`,
  `*.authorization`, `*.cookie`, `*.password`, `*.secret`, `req.headers.authorization`, …) and a
  value-based filter on the stream that replaces any registered secret value (the tokens now, every
  SecretStore value later) with `[REDACTED]` — so a secret logged in a free-text message is caught too.
- Fastify uses the same pino instance; its default request serializer logs no headers.

**global.db** (`storage/global/`) — §1.5 `projects`, `accounts`, `settings`, `schema_version`, using
the P0-03 migration runner; Drizzle schema with the same drift test.

**Entry point** — `packages/daemon/src/main.ts`: parses `--port`, starts, exits 0 after a clean stop.
The CLI (P0-07) spawns it detached.

## Files

`packages/daemon/src/`: `home.ts`, `crypto.ts`, `lifecycle/{lock,daemon-file,pid,discover,version,daemon}.ts`,
`http/{server,auth,host-check,errors}.ts`, `http/routes/{projects,daemon}.ts`,
`log/{daily-file-stream,redacting-stream,logger}.ts`, `storage/global/{migrations,schema,open-global-db}.ts`,
`main.ts`. `packages/shared/src/api.ts` (`ProjectSummary`), `errors.ts` (`DAEMON_ALREADY_RUNNING`,
`DAEMON_STARTING`). `docs/adr/0004-daemon-shutdown-route-and-host-check.md` + §2.3 row.

## Tests

- home paths and override; global.db migrations, drift test, idempotence
- start: binds 127.0.0.1 only; `daemon.json` valid and (POSIX) mode 0600; tokens differ between starts
- second start → `DAEMON_ALREADY_RUNNING`; two concurrent starts → exactly one succeeds; stale lock
  and stale `daemon.json` (dead pid) are cleaned up; port taken → `PORT_IN_USE`
- auth: no token / wrong token → 401; browser token cannot call shutdown (403); wrong `Host` → 403
- shutdown route and `stop()` remove `daemon.json` and the lock; `stop()` twice is safe
- errors: an `HqError` maps to its status and body; an unexpected error → 500 without internals
- logging: a token in a field, an `Authorization` header and a registered secret inside a message
  never reach the file; date change rotates; files older than 14 days are deleted
- discovery: running / none / stale; version check

## Dependencies (`packages/daemon`)

| Package | Version | Licence | Why                                                                      |
| ------- | ------- | ------- | ------------------------------------------------------------------------ |
| fastify | 5.12.8  | MIT     | HTTP API (§1.20 allows Fastify or Hono; `inject` keeps route tests fast) |
| pino    | 10.4.0  | MIT     | Logging (§2.8, CLAUDE.md)                                                |

No rotation library: a ~60-line `DailyFileStream` covers daily files and retention.

## Risks

- Windows file locking: `daemon.json` rename over an open file → write via temp + rename, retry once.
- pid reuse after a crash → handled by ping + lock age.

## Implementation notes

- `startDaemon` undoes every completed step (lock, global.db, server, daemon.json) if a later one fails,
  so a failed start leaves nothing behind (tested with a busy port).
- The lock and `daemon.json` are owned by a per-start nonce / local token, not the pid, so two daemons
  in one test process cannot remove each other's files.
- The bound address is checked after listen: anything but 127.0.0.1 aborts the start.
- Real-process smoke test: `node packages/daemon/dist/main.js --port 0` starts, answers
  `GET /api/projects` (200), stops on `POST /api/daemon/shutdown` (202), exits 0, leaves no
  `daemon.json` or lock. The automated real-process test comes with the CLI (P0-07).

## Results

daemon package: 57 tests (lifecycle 13, lock/version 7, logging 5, errors 4, global.db 2, + P0-03/04).

## Independent review (PR #7) — all 9 findings fixed

1. **Auth bypass (confirmed on the real daemon):** `/%61pi/projects` returned 200 without a token —
   the router decodes the path, the hook checked the raw URL prefix. Auth is now deny-by-default from
   the matched route's `config.auth` (`token` | `local` | `agent`); unknown routes need a token too.
   Regression test covers `/%61pi/…`, `/api/%70…`, `/API/…`, `//api/…`.
2. Lock visible empty between create and write → content is written to a temp file and hard-linked
   into place (atomic create with content); fallback to exclusive create where links are unsupported.
3. Check-then-delete race on stale locks → rename aside, verify it is the stale lock that was read,
   put it back otherwise; the daemon re-checks it still holds the lock after `listen`.
4. A busy live daemon could be taken over after 30 s → never: advertised-but-silent is
   `DAEMON_UNRESPONSIVE`; only a dead pid or a reused, unadvertised pid past the grace is stale.
5. Discovery could delete a fresh `daemon.json` → removes only the file it read (by token).
6. Shutdown tied to `finish` → `close`, so a client hanging up early still stops the daemon.
7. Own log stream is closed on stop and on a failed start.
8. `--port 74x0` silently became 74 → validated (zod) with a plain message; `parsePort` tested.
9. Framework 4xx errors all said `VALIDATION_FAILED` → 404/405 `NOT_FOUND`, 413 `REQUEST_TOO_LARGE`,
   415 `UNSUPPORTED_MEDIA_TYPE`.
