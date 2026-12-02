# P1-10 Allowlist layers, `network.yaml`, grants, `request_access`

Spec: full-project.md §1.7 (layers, request flow, enforcement, visibility), §1.8 (`request_access`),
§2.3, §2.6 (`network.yaml`); ADR 0007 (access events), ADR 0011 (approvals), ADR 0017.
Goal: every agent's web access is the merged allowlist of its layers; the user grants extra domains
from the Inbox for an hour, the agent or the project, and grants end on time.
Branch: `feat/p1-network`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-11.

## Design (ADR 0017)

- core `effectiveAllowlist` (pure, layer per entry, most specific wins, grants checked against `now`),
  `allowedDomains`, `expiredGrants`, `isExfilRisk`; presets strict | balanced | open (OQ-15 default).
- daemon `NetworkService`: `network.yaml` from the checkout (re-read on change; damaged → strict),
  `allowlistFor`, `allowlistsOf` (snapshot), `sweepExpired` (every 30 s).
- PreToolUse guard uses the effective list (the URL check accepts `"*"` for `open`).
- Actions route: access items approve with `payload.scope` or deny (checked before the passkey is
  spent); grant + message + wake. Domain grants only until P1-11/P1-15.

## Tests

- Pure merge: layers, most specific wins, grants per agent/project/expiry, presets, expired grants,
  exfil list.
- Daemon: request → approve for an hour → guard allows → clock +1 h → guard denies → sweeper revokes;
  deny; missing scope refused; `network.yaml` read, damaged → strict, open → everything; snapshot
  allowlists.

## Review fixes (independent review of PR #28)

Nothing blocking. Fixed: access decisions checked before the passkey is spent; `network.yaml` cached by
content; damaged file in the snapshot (`networkConfigError`); `.kdsah-hq/` protected from agents;
metadata / link-local addresses denied even under `open`; time comparisons via `Date.parse`; lasting
entries win in the list. Tests: agent and project scope, second decision 409, secret approval refused
before the passkey, same-size edit, metadata under open, `.kdsah-hq/` write denied.
