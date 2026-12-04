# P3-09 Cost and Settings

Spec: full-project.md §1.14 (cost, budgets, estimate), §1.15 (Cost and Settings screens), §1.18
(settings), §1.19 (network, grants); ADR 0032 (usage and budgets), ADR 0043 (settings changes and the
passkey), OQ-24 (sandbox mode is machine-wide); docs/plans/phase-3.md P3-09.
Branch: `feat/p3-cost` (part A), `feat/p3-settings` (part B), `feat/p3-network` (part C)
Status: In progress
Stopped at / next step: A merged (PR #79), B merged (PR #80); part C (Network) in review.

Three PRs:

- **A — Cost:** today, the last two weeks, budgets, per milestone / agent / model, estimate vs actual.
- **B — Settings:** budgets, limits, Copilot / Autopilot and its limits, the network preset and project
  list, notifications, sandbox mode, language, theme, sounds, reduced motion.
- **C — Network:** each agent's effective allowlist with its layers, grants, `request_access` history,
  blocked requests with "request on the agent's behalf" (§1.7 Visibility).

## Design (A, ADR 0055)

- `costs` projection adds `model:<model>` rows (version 2). The screen reads `state.costs`, `tasks`,
  `milestones`, `settings` and `teamProposals`; pure reads in `screens/cost/model.ts`.
- Today (UTC) and this project: API spend, with subscription use at API prices when there is any.
- Budget bars (`Meter`, `warnAt 0.8`) for the daily and project budget when set; otherwise a pointer
  to Settings.
- The last 14 UTC days as stacked bars (Recharts 3.11.3, token colours, no animation, text label).
- Per milestone (tasks added up, plan order), per agent (by name), per model, each with a share bar
  and unpriced tokens noted.
- Estimate vs actual: the approved team's low / medium / high per milestone beside tokens used.

## Tests (A)

- Unit: `screens/cost/model.test.ts` (UTC day, 14 days, breakdown order, milestone sums, 80 % / 100 %,
  newest approved estimate); core `cost.test.ts` asserts model rows.
- e2e: `tests/e2e/cost.e2e.ts` — the demo's $2.75 + $1.45 show as today and total, per agent and per
  model; screenshots dark / light × English / Hindi; no CSP violation.

## Design (B, ADR 0056)

- `GET/PUT /api/settings`: this machine's `settings.json` (sandbox mode, notifications); no passkey;
  an unreadable file is never overwritten; the CLI's `kdsah-hq sandbox` uses the same writer.
- `/p/:id/settings`, three sections:
  - **This project** (`GET/PUT /api/projects/:id/settings`): mode, agents at once, gate rounds, daily
    and project budgets, Autopilot's largest team and on-demand roles, network preset and the project's
    websites. Field errors in words; the widening reasons (core `wideningReasons`) are listed before
    saving and a widening save is confirmed with the passkey; "Use the files' values" when the
    committed files differ.
  - **This computer:** where agents run (sbx / Lite, Lite's warning, "not chosen: no one is hired");
    Telegram toggles per §1.18 kind and quiet hours.
  - **This browser:** theme, language, reduced motion, shortcuts, sounds (new, off by default).

## Tests (B)

- Unit: core widening (unchanged sentences), `screens/settings/model.test.ts` (round trip, empty
  fields, errors per field, every reason in both languages, quiet hours), daemon
  `machine-settings.test.ts` (defaults, keeps the rest of the file, refusals, unreadable file kept,
  token).
- e2e: `tests/e2e/settings.e2e.ts` — files differ → accept; a narrowing save; a bad domain; a widening
  save confirmed with the virtual passkey; sandbox Lite with its warning; quiet hours refused then
  saved and read back; screenshots dark / light × English / Hindi.

## Design (C, ADR 0057)

- `GET /api/projects/:id/network`: every agent's allowlist now (layers, exfil flag) and the network.yaml
  error; read again on grants, settings, team or request changes and once a minute.
- `networkBlocked` projection (newest 200 `network.blocked`), in the snapshot and the browser's view.
- `POST /api/projects/:id/access-requests`: a domain asked for on an agent's behalf, recorded by the
  same function as `request_access` (actor `user`); decided in the Inbox with the passkey.
- Settings → Network: each agent's list (collapsible) with layer and expiry; blocked requests with
  "Ask for it on X's behalf", "Waiting in your Inbox", "Allowed now", "An address", "No longer on the
  team"; grants in force; access requests with status. Exfil warnings everywhere a domain shows, and on
  the Inbox access card.
- Taking a grant back early: OQ-31, not built.
- The Hindi dictionary becomes a lazy chunk (first load back under budget).

## Tests (C)

- Unit: core `networkBlocked` (keeps newest), UI `settings/network.test.ts` (coverage of subdomains,
  each blocked state, ordering, ended grants), daemon `http/network.test.ts` (fresh allowlist with a
  grant, request as user, duplicate refused, address / unknown agent / other kind / agent token
  refused, snapshot carries the log); MCP tool tests unchanged.
- e2e: Network section in `settings.e2e.ts` — layers, grant, three blocked rows (address, exfil, ask),
  the request opens an Inbox item.
