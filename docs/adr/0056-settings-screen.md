# ADR 0056: The Settings screen — this machine's settings, notification choices, widening in words

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-09 (docs/plans/p3-09-cost-settings.md)

## Context

§1.15 lists a Settings screen; phase-3.md P3-09 puts budgets, limits, Copilot / Autopilot and its limits,
network, notifications (Telegram toggles, quiet hours), sandbox mode (machine-wide, OQ-24), language,
theme, sounds and reduced motion there. `GET/PUT /api/projects/:id/settings` (ADR 0043) covers the
project. Nothing in the API reads or writes this machine's `~/.kdsah-hq/settings.json`; only
`kdsah-hq sandbox` writes it. §1.18 asks for per-event toggles and quiet hours but not where they live,
and Telegram itself comes in P3-12.

## Decision

1. **`GET/PUT /api/settings`** (UI, browser token) read and change this machine's settings:
   `sandboxMode` and `notifications`. No passkey (OQ-24). The file stays owner-only and is written beside
   itself and renamed over, as `kdsah-hq sandbox` did; the CLI now calls the same daemon function. A
   file that cannot be read is never overwritten: the PUT is refused (409) and Settings shows why.
   Changing the sandbox mode affects later hires only (agents keep the sandbox they were hired into);
   hires that waited for a first choice are tried again at once.
2. **Notifications live in `settings.json`** (`notifications.events`: one toggle per §1.18 "Sent"
   kind — needs you, milestone done, gate failed after max rounds, budget warnings, rate-limit pauses,
   watchdog escalations — all on by default; `notifications.quietHours`: `from`/`to` as `HH:MM` in this
   machine's local time, may cross midnight, never equal). They are machine-wide because the Telegram
   bot and its paired chat are. P3-12 reads them; nothing is sent before then. The file's version stays
   1: the new field is optional.
3. **Widening in the reader's words.** Core's `wideningReasons` returns the reasons as data;
   `wideningChanges` (the daemon's English list) is built from it, unchanged. The form shows the reasons
   before saving, in Hindi or English, and a widening save runs the passkey ceremony bound to exactly
   those settings (ADR 0043); a narrowing save applies at once. "Use the files' values" sends the
   files' settings with their hash and follows the same rule.
4. **This browser:** language, theme, reduced motion and keyboard shortcuts (as before) and a new
   `sounds` preference (off by default, `hq.sounds`), for §1.15's optional soft sounds; the office plays
   them in P3-11. On the Settings screen they sit in their own section instead of the footer bar.
5. **Network** (per-agent allowlists with their layers, grants, `request_access` history, blocked
   requests) is the next part of P3-09 with its own ADR.

## Consequences

- `full-project.md` §2.3 lists `GET/PUT /api/settings`.
- The e2e daemon's home is temporary, so tests change the machine settings freely.
