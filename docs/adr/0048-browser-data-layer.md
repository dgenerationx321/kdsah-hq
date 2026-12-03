# ADR 0048: The browser runs core's projections; the token lives in the tab

Date: 2026-12-04 · Status: Accepted · Phase plan: docs/plans/phase-3.md §3, P3-03

## Context

§1.15 makes the office and the dashboard "views of the same event stream", and §1.16 sends a snapshot
once, then deltas. The browser must therefore turn events into the same rows the daemon has. §2.2 said
"`ui` and `office` import only `shared` types", which would force a second implementation of every
projection in the UI — two state machines that drift. The browser token arrives in the URL fragment
(ADR 0024) and must not stay there, yet a reload, a second tab or a link from Telegram must still work.

## Decision

1. **Projections in the browser:** `core` gains `createProjectionView(registrations, seed)` — pure, no
   storage: seeded from the snapshot (`state` per projection, `lastEventId`), then `apply(events)` with
   each projection's own `apply` and the same pruning of settled rows (ADR 0008), once per batch like the
   engine's append. A gap in event ids or an
   event a projection refuses reports a divergence; the page then takes a new snapshot. `UI_PROJECTIONS`
   is `HQ_PROJECTIONS` minus bookkeeping no screen shows (`usageOffsets`, `taskNumbers`). §2.2 now reads:
   `ui` and `office` import `shared` and the pure projection code of `core` (core stays I/O-free, so this
   adds no I/O to the browser).
2. **Token:** read from `#t=` on load and removed from the address bar with `history.replaceState`
   before anything else runs; kept in `sessionStorage` (this tab only; memory when storage refuses). A tab
   without it asks open HQ tabs over a same-origin `BroadcastChannel`; with no answer in 500 ms the page
   says to run `npx kdsah-hq`. A 401 forgets it.
3. **Resync:** on a divergence the page takes one snapshot (events are ignored meanwhile), closes the
   socket and opens a fresh one that replays from the snapshot — the daemon never resends events on a
   connection that already sent them. Each open project is a session object; closing or reopening it
   invalidates work still in flight (StrictMode, fast navigation), so no socket is left behind. A socket
   that closes before it ever opened triggers one API call: a 401 there forgets the token, closes every
   socket and stops this tab from handing the token to other tabs.
4. **API and WebSocket clients:** typed from `shared`; the WebSocket sends the token as a subprotocol,
   `resume-from` the view's last id, reconnects with backoff (0.5 s doubling to 10 s, jitter; at once
   after close code 1013) and restores terminal subscriptions.
5. **Store:** Zustand (MIT); components select slices so a delta re-renders only what changed.
6. **CSP stays strict:** zod runs in jitless mode in the browser (`z.config({ jitless: true })`, imported
   first), so it never tries `new Function` — the CSP keeps no `unsafe-eval`.

## Consequences

- One implementation of every state machine; a replay test compares the view with the daemon's engine.
- The first load grows with `core`, `shared` and zod (about 121 kB gzipped, budget 180 kB); the office
  stays a lazy chunk.
- Links never carry the token; a Telegram link (P3-12) opens a tab that borrows it from an open one.
