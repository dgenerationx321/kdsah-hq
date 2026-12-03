# ADR 0043: Project settings live in the event log; widening changes need the passkey

Date: 2026-12-03 · Status: Accepted · OQ-28 (answered: the suggested default) · Phase plan:
docs/plans/phase-3.md (P3-01)

## Context

§2.3 gives the UI `PUT /api/projects/:id/settings` for budgets, limits, modes and network, and §2.6 keeps
mode and limits in `.kdsah-hq/project.json` and the network preset and lists in `network.yaml`, both
committed. Until now HQ read both files from the user's checkout on every pass, so:

- writing them from the UI would dirty the user's checkout (HQ never writes tracked files, ADR 0014) and
  race with agents' PRs that touch them;
- a merged PR that changed them (and a `git pull`) would raise budgets or open the network without the
  user ever deciding it;
- nothing said which changes a prompt-injected agent with the browser token could make (§1.13, ADR 0011).

## Decision

1. **Settings** = `{ mode, limits, network: { preset, project } }` (`ProjectSettingsSchema` in `shared`):
   the user-owned part of the two files. Identity (id, name, provider, branch), check commands and the
   per-role / per-agent domain lists stay in the files and are still read live.
2. **Event:** `settings.changed { settings, source: "file" | "user", fileHash? }`; projection `settings`
   (key `current`) keeps the settings, their source and the hash of the files' settings last taken.
3. **Seeding:** right after `project.created`, and when a project registered before this ADR opens, HQ
   appends one `settings.changed` from the files (`source: "file"`). `project.json` must exist and parse:
   a missing one (a moved folder, an unmounted drive, a deleted file) is unreadable, never "defaults", so
   nothing is seeded and callers keep what they had; a broken `network.yaml` seeds the strict preset with no
   list (ADR 0017's fail-closed rule); a missing `network.yaml` is the default preset (§1.7). A failed seed is
   not parsed again until the files' content changes.
4. **Reading:** `registry.config()` returns the file's identity and checks with mode and limits from the
   settings — also while the file is broken (identity then comes from the registry), so a damaged file never
   drops a budget. The network service takes preset and project list from the settings; a damaged
   `network.yaml` still fails closed to the strict preset (ADR 0017).
5. **Changing:** `PUT { settings, acceptFileHash?, approval? }` appends a user `settings.changed` and
   never writes the files. `GET` returns the settings, the files' settings and hash (or their error) and
   `fileDiffers`; a later change of the committed files is applied only when the user sends their values
   with `acceptFileHash` (refused if the files changed meanwhile or the values differ).
6. **Passkey:** `wideningChanges(from, to)` (pure, `core`) lists what gives HQ more power or spend —
   Copilot → Autopilot; `maxParallel`, `maxGateRounds` or `maxAgents` up (an unset `maxAgents` becoming
   set); a budget raised or removed; a new on-demand role; a more open preset (strict < balanced < open);
   a new project domain. Any such change needs a passkey approval with a new binding kind
   `{ kind: "settings", projectId, fromHash, toHash }` (`POST /api/approvals/options` with
   `{ projectId, purpose: "settings", settings }`), so an approval covers exactly one change from exactly
   the current settings; narrowing changes apply at once. A change that lands while the passkey is asked
   makes the slower one fail with a conflict.
7. While a project has no settings (its `project.json` cannot be read), `GET` shows `settings: null` with
   the files' error, and `PUT` and settings approvals are refused with a conflict: measuring a change from
   defaults would let it drop a budget the file still enforces, with no passkey.
8. Personal settings (Telegram toggles, quiet hours) go to `~/.kdsah-hq/settings.json` with P3-12;
   language, theme, sounds and shortcuts stay in the browser.

## Consequences

- Still read live from the committed files: identity, check commands and the per-role / per-agent domain
  lists. A change to them reaches the user's checkout only through a merge the user approved with the
  passkey (approval 3) and a pull; moving them into the settings is left to a later task if needed.

- Editing `project.json` by hand no longer changes limits by itself; HQ's messages point to Settings, and
  Settings (P3-09) shows the difference with one "accept" action.
- The event log is the single record of who changed what; every client sees changes as deltas.
- Tests that changed limits through the files now use the settings API (with the passkey where widening).
