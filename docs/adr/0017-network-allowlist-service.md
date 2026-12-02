# ADR 0017: Network allowlist service, presets and grant decisions

Date: 2026-12-02 · Status: Accepted (presets: suggested default, OQ-15) · Phase plan:
docs/plans/phase-1.md (P1-10)

## Context

§1.7 defines the allowlist layers (base, stack, role, project, grant), the request flow (allow for one
hour, for this agent, for the project, or deny), automatic expiry, data-exfil warnings and the
`network.yaml` preset (`strict | balanced | open`), but not what each preset means, where the merged list
lives at run time, or what happens when `network.yaml` is damaged.

## Decision

1. **Pure merge in core** (`effectiveAllowlist`): every entry keeps its layer; a domain listed twice keeps
   the most specific layer (grant > project > role > stack > base); `network.yaml`'s project list, the
   agent's role list and the agent's own list form the project layer; grants count for their agent or
   the whole project until `expiresAt` (checked against an injected time, so a grant ends on time even
   before the sweeper revokes it).
2. **Presets** (suggested default, OQ-15): `strict` = base + project + grants; `balanced` (default) =
   plus stack and role; `open` = every domain allowed (`"*"`), shown with a warning.
3. **Daemon network service**: reads `.kdsah-hq/network.yaml` from the user's checkout (re-read when it
   changes); a missing file is the default (balanced); a **damaged file means `strict`** (fail closed,
   logged). The PreToolUse guard checks web calls against each agent's effective list; the sandboxes apply
   it on every grant and expiry (P1-11, P1-12). The project snapshot carries `allowlists` (entries, layer,
   expiry, data-exfil flag) for Settings → Network.
4. **Decisions**: an access Inbox item is approved with `payload.scope` (`hour | agent | project`) or
   denied, through the passkey-confirmed actions route (Telegram never resolves anything, ADR 0011);
   approval appends `access.granted` (one-hour grants carry `expiresAt`), the agent gets a message and is
   woken. Domain grants only for now: secret and account grants arrive with the sandboxes and accounts
   wiring (P1-11, P1-15).
5. **Expiry sweeper**: every 30 s the daemon appends `access.revoked { reason: "expired" }` for grants
   that ended.

6. **Review fixes (PR #28):** an access decision is fully checked (still pending; domains only) before the
   passkey confirmation is spent; `network.yaml` is cached by content (an edit within the file system's
   timestamp granularity is never missed) and a damaged file is reported as `networkConfigError` in the
   snapshot; `.kdsah-hq/` (the user's HQ config) is protected from agent writes; cloud-metadata and
   link-local addresses stay denied even under `open`; grant times are compared as times; a lasting
   entry wins over an expiring one in the displayed list.

## Consequences

- The stack and role layers are empty until the stack registry and role files (Phase 2) fill them.
- `open` disables the allowlist for the project's agents — the UI shows it as a warning.

## Spec sections changed

§1.7 (preset meaning; damaged `network.yaml` → strict), §2.3 (snapshot `allowlists`).
