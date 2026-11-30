# ADR 0004: Daemon shutdown route, instance lock and Host header check

Date: 2026-11-30 · Status: Accepted · Plan: docs/plans/p0-05-daemon-lifecycle.md

## Context

- `npx kdsah-hq stop` (§1.17) must stop the daemon gracefully: close databases, remove `daemon.json`,
  let agents reach a checkpoint later. On Windows (supported, §1.2) there is no SIGTERM;
  `process.kill(pid)` is a hard kill that skips all cleanup. §2.3 has no route for this.
- §1.4 says one daemon per machine. Checking `daemon.json` alone has a race: two starts can both see
  no file and both bind (on different ports).
- §1.13 lists "local UI hijack" with binding to 127.0.0.1 as a mitigation. A web page can still reach a
  loopback server through DNS rebinding (a hostname that resolves to 127.0.0.1), so binding alone is
  not enough for the HTTP routes.

## Decision

1. Add `POST /api/daemon/shutdown`, allowed only with the local token from `daemon.json` (the browser
   token gets 403). It answers 202 and then stops the daemon.
2. Hold `~/.kdsah-hq/daemon.lock`, created atomically (`open wx`) before binding. A lock whose pid is
   dead, or whose pid is alive but silent past a 30 s grace period (pid reuse), is stale.
3. Refuse (403) any request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>`.

## Consequences

- `kdsah-hq stop` behaves the same on macOS, Linux and Windows.
- Exactly one of two simultaneous starts wins (tested).
- DNS-rebinding pages cannot talk to the daemon even if they guessed a token.
- After a hard kill, the next start cleans up the stale lock and `daemon.json`.

## Spec sections changed

- §2.3 HTTP and WebSocket API: new row for `POST /api/daemon/shutdown`.
