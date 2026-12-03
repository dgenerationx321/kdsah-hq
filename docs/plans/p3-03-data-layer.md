# P3-03 Data layer: the browser's view of the event stream

Spec: full-project.md §1.3 (engine/UI split), §1.16 (snapshot once, then deltas; event → UI < 100 ms),
§2.2 (packages and their imports), §2.3 (API, WebSocket, ADR 0005 subprotocol token); ADR 0024 (token in
the fragment), ADR 0045 (snapshot, redaction, paging), ADR 0046 (UI package); docs/plans/phase-3.md §3.
Branch: `feat/p3-data-layer`
Status: In progress
Stopped at / next step: built (ADR 0048), in review.

## Design (ADR 0048)

### One stream, one set of projections

- `core`: `createProjectionView(registrations, seed)` — a pure, storage-free view of the projections:
  seeded from a snapshot (`state` per projection and `lastEventId`), then `apply(events)` with each
  projection's own `apply` and the same pruning of settled rows (ADR 0008). An illegal transition or an
  event id gap reports `diverged`, and the client takes a new snapshot. The UI's projections are
  `HQ_PROJECTIONS` minus internal bookkeeping (`usageOffsets`, `taskNumbers`).
- §2.2's rule "`ui` and `office` import only `shared` types" becomes "… import `shared` and the pure
  projection code of `core`" (full-project.md updated in this PR): the browser then shows exactly what
  the daemon decided, with no second implementation to drift.
- A test replays a recorded log through the daemon's engine and through the view and compares every
  projection.

### Token (ADR 0024, phase-3.md §3)

- On load: `#t=<token>` is read, removed from the address bar (`history.replaceState`) and kept in
  `sessionStorage` (this tab only).
- A tab without a token asks open HQ tabs over a same-origin `BroadcastChannel` (`hq-token`); a tab that
  has one answers. No answer within 500 ms: the page says "run npx kdsah-hq" (`app.noToken`).
- A 401 from the API or the WebSocket clears the stored token (the daemon restarted) and shows the same.

### API client

- `api.get/post/put` with `Authorization: Bearer`, JSON bodies, `HqError` shape turned into
  `{ code, message, fix }` for the screens; `GET /api/projects`, `/snapshot`, `/events`, `/messages`,
  `/settings`, `/limits` typed from `shared`.

### WebSocket client

- `ws://<host>/ws?project=<id>` with subprotocols `["kdsah-hq.v1", "bearer.<token>"]`; first message
  `resume-from` with the snapshot's `lastEventId`; `events` applied to the view; `limits` kept; terminal
  `sub-term` / `unsub-term` with listeners.
- Reconnect with backoff (0.5 s doubling to 10 s, jitter), resuming from the last applied id; a new
  snapshot only when the server's ids go backwards (a new daemon) or the view diverged (§1.16).
- Close code 1013 ("too far behind") reconnects at once.

### Store

- Zustand 5.1.0 (MIT, Nov 2026): per project `{ status, view state, lastEventId, limits, error }`;
  components select slices (`useProject(id, (s) => s.tasks)`), so a delta re-renders only what changed.
- Event → UI latency probe in dev builds: the `at` of each applied event against `performance.now()`
  drift-corrected, logged as p50/p95 (budget < 100 ms).

### The shell uses it

- The shell lists the projects (`GET /api/projects`, Lobby line) and shows the connection state, so the
  data layer is exercised end to end until the Lobby (P3-04) replaces it.

## Tests

- Core: the view applies events like the engine (replay parity), prunes settled rows, reports
  divergence on an illegal event and on an id gap, ignores events at or below its id.
- UI (unit, jsdom-free where possible): token from the fragment, stripped, stored; BroadcastChannel
  handoff; reconnect backoff schedule; re-snapshot decision; store slices.
- E2E: opening `/#t=<token>` leaves no token in the URL, lists the projects, connects the WebSocket, and a
  new event on the daemon reaches the page; a second tab without the token gets it from the first; a wrong
  token shows the "run npx kdsah-hq" message.
