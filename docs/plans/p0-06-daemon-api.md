# P0-06 Project registry, HTTP + WS API

Spec: full-project.md §1.4 (project identity, second clone prompt, pause/resume), §1.5 (events,
projections), §1.11 (repo entry points: existing local repo reads `origin`), §2.3 (routes, WS
messages, origin check), §2.6 (`project.json`), ADR 0002 (pause events), ADR 0004 (auth).
Phase plan: docs/plans/phase-0.md → P0-06.
Goal: register a local repo as a project (stable id in a committed `project.json`), open one runtime
per project (project.db + event store + projections), pause/resume, serve a snapshot, and stream
event deltas over WebSocket with reconnect via `resume-from`.
Branch: `feat/p0-daemon-api`
Status: In review (autonomous mode)
Stopped at / next step: implemented; PR open, review + CI, then merge. Next: P0-07 CLI.

## Design

**Git reads** — `packages/adapters-git/src/git/run.ts`: `runGit(args, { cwd })` via `execFile` (no
shell), scrubbed env (`GIT_TERMINAL_PROMPT=0`, no inherited `GIT_*` dirs), typed
`HqError('GIT_FAILED')`. Read helpers: `repoRoot(path)` (`rev-parse --show-toplevel`),
`originUrl(path)` (`remote get-url origin`, absent → undefined), `defaultBranch(path)`
(`symbolic-ref refs/remotes/origin/HEAD`, else current branch, else `main`). P0-08 builds on this file.

**Registration** — `POST /api/projects { path, onRemoteExists? }` (`projects/register.ts`):

1. Resolve the repo root (not a git repo → `VALIDATION_FAILED` with a fix).
2. If `<root>/.kdsah-hq/project.json` exists → reuse its id (§1.4: the id never comes from the folder).
   - Same id already registered at the same root → return it (idempotent, 200).
   - Same id registered at a **different** root (a second clone with the committed file) → 409
     `PROJECT_REMOTE_EXISTS` unless `onRemoteExists`: `open-existing` returns the existing project
     without registering this folder; `create-new` mints a new id and rewrites this clone's file.
3. Else: another project already has the same normalised `origin` → same 409 / choice.
4. Else mint `<slug(folder)>-<6 hex>`, write `project.json` (pretty JSON, trailing newline), insert the
   `global.db` row, create `projects/<id>/`, open its runtime, append `project.created` → 201.

- Remote URL normalisation for comparison: lowercase host, strip credentials, `.git` suffix and
  trailing slash; `git@host:o/r` ≡ `https://host/o/r`. Credentials are never stored or logged.
- Provider detection: host `github.com` → github; host containing `gitlab` → gitlab; anything else
  (self-hosted, local path) → unset until connected.

**ADR 0005 — `provider` optional in `project.json` until a provider is connected.** §2.6 lists it,
but §1.11 allows repos with no remote yet ("new project") and self-hosted hosts that cannot be
recognised from the URL; the wizard (Phase 3) and GitProvider setup (Phase 1) fill it in. `version`
stays 1 (adding an optional field is compatible).

**Project runtimes** (`projects/runtime.ts`, `projects/registry.ts`) — one per project, opened lazily
and cached: `openProjectDb` → projection engine (`PHASE0_PROJECTIONS`, SQLite sink) → `rebuild()` →
event store with the engine as participant, project logger child. Closed on daemon stop.

**Pause / resume** — `POST /api/projects/:id/pause|resume`: append `project.paused { reason: user }` /
`project.resumed` (ADR 0002) and set `projects.status`; already in that state → 200 no-op (no
duplicate event). Stopping agents arrives with agents (P0-10/11).

**Snapshot** — `GET /api/projects/:id/snapshot`: `{ project, lastEventId, tasks, agents,
pullRequests }` from the projections (§2.3 "full projections once, on connect").

**WebSocket** — `GET /ws?project=:id` (`@fastify/websocket`):

- Auth: browsers cannot set headers on a WebSocket, and a token in the query string would land in
  logs, so the token travels as a subprotocol: `new WebSocket(url, ["kdsah-hq.v1", "bearer.<token>"])`.
  The server answers with `kdsah-hq.v1`. **ADR 0005** records this. Missing/invalid → 401 on upgrade.
- Origin (§2.3): absent (CLI, tests) or `http://127.0.0.1:<port>` / `http://localhost:<port>` → ok;
  anything else → 403. Host check from P0-05 applies too.
- Server → client `{ t: "events", from, events }` batched every 50 ms; per-connection cursor
  `lastSentId` so live and replayed events are never duplicated or reordered.
- Client → server (zod-validated): `resume-from { eventId }` → backlog from the store in pages, then
  live; `sub-term`/`unsub-term` accepted and kept for P1 terminals; invalid message → close 1008.
- Backpressure: if a socket's buffered amount exceeds 4 MB the connection is closed (1013) and the
  client reconnects with `resume-from`; a slow browser cannot grow daemon memory.

## Files

`packages/adapters-git/src/git/{run,read}.ts`; `packages/daemon/src/projects/{register,registry,
runtime,remote-url,slug}.ts`; `packages/daemon/src/http/routes/{projects,snapshot}.ts`;
`packages/daemon/src/ws/{hub,auth}.ts`; `packages/shared/src/config/project-json.ts` (optional
provider), `api.ts` (snapshot type); `docs/adr/0005-registration-and-websocket-auth.md`; §2.6 note.

## Tests

- git read helpers on real temp repos (no remote, https remote, ssh remote, path with spaces)
- remote normalisation table; slug; id format
- register: new repo → 201, `project.json` written and valid, global row, `project.created` event;
  again → same id 200; not a repo → 400; two folders same name → different ids; second clone with the
  committed file → 409 then `open-existing` / `create-new`; same remote without file → 409 + choices
- pause/resume: events appended once, status updated, no-op repeats; unknown id → 404
- snapshot reflects projections; runtime rebuilds after daemon restart (same snapshot)
- WS: no token / bad token / foreign origin rejected; batched deltas arrive in order; `resume-from`
  after a disconnect delivers exactly the missed events, no duplicates; invalid message closes 1008;
  backpressure limit closes 1013

## Dependencies

| Package            | Version             | Licence | Why                                                     |
| ------------------ | ------------------- | ------- | ------------------------------------------------------- |
| @fastify/websocket | 11.3.7              | MIT     | WebSocket route on the same Fastify server (§1.20 `ws`) |
| ws                 | 8.23.1 (dev, tests) | MIT     | WebSocket client in tests                               |
| @types/ws          | 8.18.2 (dev)        | MIT     | Types for ws                                            |

## Implementation notes

- **Projection row types moved to `shared`** (`TaskRow`, `AgentRow`, `PullRequestRow`, `AgentView`), so
  the snapshot type and the future UI import only `shared` (§2.2 rule); core re-exports them.
- **Real bug found while testing:** a refused WebSocket upgrade (401/403/404) was answered on the raw
  socket, which `@fastify/websocket` then left open; Node kept counting it, so `app.close()` never
  finished and the daemon could not stop. Any single bad upgrade (e.g. from a web page) would have
  blocked shutdown. Fixed with an `onResponse` hook that destroys the socket of an upgrade that did not
  become a WebSocket, plus `forceCloseConnections: true`. The WS auth test covers it (it hung before).
- `remoteKey` treats only network schemes as URLs, so `C:\git\repo.git` is a local path, not scheme `c:`.
- Snapshot reads projections and `lastEventId` in the same synchronous tick, so they always agree.
- Test harness `packages/daemon/src/testing/harness.ts` (temp homes, real repos, running daemons) is
  reused by later tasks.

## Results

445 tests (registry 22, WebSocket 6, git helpers 8, + earlier). ADR 0005 written; §2.3 and §2.6 updated.

## Independent review (PR #8) — all 10 findings fixed

1. A registered folder could become a second project when `project.json` vanished → the folder's
   existing row wins and the file is restored; `repo_root` is now UNIQUE (global.db migration 2).
2. Overlapping registrations of one folder both created → registrations run one at a time; all git
   reads happen before a synchronous decide-and-write step.
3. `GET /api/projects` lost its priority order → `ORDER BY priority DESC, created_at`.
4. A repeated `resume-from` rewound the cursor and resent events → the cursor never moves back.
5. Self-hosted GitLab saved without its server → `baseUrl: https://<host>`.
6. A replay kept reading after the socket closed and could stall the event loop → it stops when the
   socket closes, yields between pages, and live events wait while a replay runs (so none are lost).
7. A committed `project.json` was rewritten on registration → left untouched unless the id changes.
8. Local remote paths were compared case-insensitively on Linux → only on Windows/macOS.
9. Missing git or a missing folder was reported as "not a git repository, run git init" → separate,
   accurate errors.
10. `@types/ws` was a caret range → pinned to 8.18.2.

6 of the new regression tests fail on the pre-fix code. Total 453 tests.
