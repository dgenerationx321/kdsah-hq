# ADR 0057: Settings → Network — live allowlists, the blocked-requests log, asking on an agent's behalf

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-09 (docs/plans/p3-09-cost-settings.md)

## Context

§1.7 Visibility: "Settings → Network shows each agent's effective list with the layer each entry came
from, plus a log of blocked requests (Lite proxy log; sbx where the policy reports it) with one-click
'request on the agent's behalf'. Domains that let data out easily (paste sites, file-sharing, generic
webhooks) show a warning before approval." The snapshot carries each agent's allowlist once (ADR 0045),
but grants, expiry and settings change it. `network.blocked` events exist (ADR 0018) but nothing keeps
them for the UI, and no route lets the user open an access request.

## Decision

1. **`GET /api/projects/:id/network`** returns every agent's allowlist (with layers and the exfil flag)
   and the network.yaml error, computed now. Settings reads it again when grants, settings, the team or
   access requests change, and once a minute (one-hour grants end).
2. **A `networkBlocked` projection** keeps the newest 200 `network.blocked` events, keyed by event id;
   it is in the snapshot and the browser's view, so new ones appear live. Older ones stay in the event log.
3. **`POST /api/projects/:id/access-requests`** (`{ agentId, kind: "domain", value }`, browser or CLI
   token) records `access.requested` and its Inbox item exactly as the agent's own `request_access` does
   (one shared function), with `actor: "user"` and a reason saying the user asked from the log. The user
   then decides in the Inbox with the passkey, as for any request: asking is not granting. An address
   (not a domain), an unknown or stopped agent, or a second pending request for the same thing is
   refused. Only domains: the log only holds hosts.
   Hosts are compared as the proxy compares them (lower case, no trailing dot), on the server and in
   the UI; the UI offers "ask" only for names the domain rule accepts, and only once the lists are read.
   Repeats of one agent and host show as one row with a count.
4. **Exfil warnings** (core `isExfilRisk`) show on allowlist entries, blocked requests, request history
   and on the Inbox access card before the user approves.
5. **Taking a grant back early** is not built: the spec names no such action (OQ-31).
6. **Hindi strings load on demand.** Every screen adds strings in both languages; the first load passed
   its 180 kB budget. The Hindi dictionary is now its own chunk, loaded before the first render when
   Hindi is the saved language and before switching to it (first load about 165 kB gzipped).

## Consequences

- `full-project.md` §2.3 lists both routes.
- The Settings screen has four sections: this project, network, this computer, this browser.
