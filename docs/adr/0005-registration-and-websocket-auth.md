# ADR 0005: Optional provider at registration, WebSocket token and resume protocol

Date: 2026-12-01 · Status: Accepted · Plan: docs/plans/p0-06-daemon-api.md

## Context

- §2.6 lists `provider` in `project.json`, but §1.11 also allows a repo with no remote yet ("new
  project"), and a self-hosted GitLab cannot always be recognised from its URL. Requiring `provider`
  would make registration fail before the user has had a chance to connect a provider (Phase 1
  GitProvider, Phase 3 wizard).
- §2.3 says WebSocket requests "without the token get 401" but not how the token is sent. Browsers
  cannot set an `Authorization` header on a WebSocket, and a token in the query string ends up in
  access logs and browser history.
- §2.3 defines `resume-from` but not when live events start flowing, which decides whether a client
  can miss or duplicate events between loading the snapshot and opening the socket.

## Decision

1. `project.json.provider` is optional (still `version: 1`; adding an optional field is compatible).
   It is filled in when the host is recognised (`github.com`, `gitlab.com`, `gitlab.*`) or when the
   user connects a provider.
2. The WebSocket token is sent as a subprotocol: `new WebSocket(url, ["kdsah-hq.v1", "bearer.<token>"])`;
   the server answers with `kdsah-hq.v1`. Origin must be absent (CLI) or this daemon's loopback origin.
3. The client loads `/snapshot`, connects, and sends `resume-from` with `snapshot.lastEventId` as its
   first message. Live events are held until then; the server keeps a per-connection cursor so every
   event is delivered exactly once, in order. A client that never sends `resume-from` while 10,000
   events pile up, or that falls 4 MB behind, is closed with 1013 and reconnects.

## Consequences

- Registration works for every repo; provider-dependent features check for the provider and point
  the user to connect one.
- Tokens never appear in URLs or logs.
- No gap and no duplicates between snapshot and stream (tested), and a slow client cannot grow daemon
  memory without bound.

## Spec sections changed

- §2.3: the WebSocket token and first-message rule.
- §2.6: `provider` optional until connected.
