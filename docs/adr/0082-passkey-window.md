# ADR 0082: How long a passkey approval lasts, a user setting (OQ-36)

Date: 2026-12-09 · Status: Accepted (the user's choice) · Amends ADR 0011 and §1.13 ("every approval
needs the user's passkey")

## Context

In the first local run the user found the passkey irritating. It is asked to approve the spec, then
again to merge, and again at every later step. The user asked for a setting that controls how long a
passkey approval lasts, including an option to never ask, merges included.

ADR 0011 makes the passkey the only thing that stops a Lite agent from approving its own work. The agent
runs as the user and can read every file HQ writes, including the local token.

## Decision

1. **A machine setting, `approvals.passkeyWindow`** in `~/.kdsah-hq/settings.json`. The values are
   `always` (the default and the old behaviour), `15m`, `1h`, `8h` and `never`.
2. **The window.**
   - After a passkey confirms a decision (an approval point, a widening settings change, or allowed
     stack domains), the next such decisions inside the window need no passkey.
   - `POST /api/approvals/options` then answers `{ skip: true }`, and the UI asks the device nothing.
   - The window is kept in the daemon's memory only, never written to disk. A restart asks again.
3. **`never`.** No decision asks for the passkey. Settings shows a plain warning that in Lite mode a
   faulty or hijacked agent could then approve its own work, and that sbx is the hard boundary.
4. **Pinned while HQ runs.**
   - The setting is read once at start and kept in memory, like the passkey list (ADR 0011 §5). A
     running daemon changes it only through the passkey-confirmed route.
   - An agent that edits `settings.json` changes nothing until the next restart. A restart with an
     edited file is still possible: Lite's honest limit, the same one ADR 0011 states for code running
     as the user.
   - A passkey reset sets it back to every time.
5. **What the setting never removes.**
   - Changing the setting always needs the passkey (`PUT /api/approvals/policy`, bound to the new
     value). This way an agent holding the local token cannot switch the passkey off over HTTP.
   - Adding a passkey always needs one.
   - While the passkey list looks tampered with, nothing is skipped.
   - A settings file that cannot be read counts as `always`.
6. **Audit.** Every decision still appends `approval.confirmed`. Its `passkeyId` is the passkey's id,
   `window:<id of the passkey that opened the window>`, or `policy:never`. The timeline says which.
   If a window ends between asking and sending, the UI asks for the passkey once more.
7. **Telegram** still only notifies and links to the browser.

## Consequences

- The default keeps ADR 0011's guarantee. A longer window or `never` is the user's informed trade.
- A window cannot be opened by an agent: it opens only after a real passkey confirmation.
- `never` still has to be chosen once with the passkey.
- Planned next, the user's choices of the same day:
  - Autopilot merges PRs whose gates pass (OQ-37).
  - Agents' questions go to the lead first (OQ-38).
