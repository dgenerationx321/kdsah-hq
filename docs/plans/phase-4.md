# Phase 4 — Launch (phase plan)

Spec: full-project.md §1.13 (threat model), §1.19 (open source, licensing and release), §1.21 (Phase 4),
§1.22 (risks and open questions); Part 3 "Phase 4 — Launch"; §3.4 (definition of done).
What exists: Phases 0–3 done (gates: docs/gates/phase-1.md … phase-3.md). Changesets is set up
(`.changeset/`); every workspace package is private at 0.0.0; `LICENSE` (Apache-2.0) and
`THIRD_PARTY_NOTICES.md` exist; the README is a stub; CI runs Ubuntu, Windows and bare Linux on every PR
and macOS by hand (ADR 0013).

Status: Waiting for the user's approval (Part 3: "write docs/plans/phase-4.md and stop for approval")
Stopped at / next step: this plan.

---

## 1. Goal and gate

Anyone can run `npx kdsah-hq` on macOS, Ubuntu or Windows and get the product the spec describes,
installed from npm with provenance, with honest docs, a security policy and published benchmark results.

> **Gate:** v1.0.0 published on npm after the user confirms the name, trademark and licence checks.

Carried into this phase (deferred by the user, to be done before v1): the real-agent runs (Phase 1 runs
2–8, OQ-16; the Phase 2 real run, OQ-17), the usability sessions on each OS (Phase 3 gate), a real-Mac
check of the event → UI and 60 fps budgets (the hosted macOS runner measured p95 ~138 ms), and OQ-31.

## 2. What only the user can do (stop points, CLAUDE.md)

- Name, trademark and licence: npm name `kdsah-hq`, GitHub organisation, domain, trademark search,
  Apache-2.0 with an IP/legal expert (§1.19, §1.22). Nothing is published before the user confirms.
- npm: creating the npm organisation/token, enabling provenance (trusted publishing), the first publish.
- Real AI accounts and money: the benchmark runs with real agents, the real-agent gate runs.
- Terms re-check (§1.22): Anthropic and OpenAI terms for user-logged-in CLIs in multi-agent setups.

## 3. Tasks (one PR each, in order)

| #     | Branch               | Title                                                                                                                                                                                                                                                                                           |
| ----- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P4-01 | `feat/p4-packaging`  | The publishable package: `kdsah-hq` bin bundling the workspace (daemon, UI build, skills), `npm pack` smoke test on all three OSes, upgrade/migration test from the previous schema versions (ADR)                                                                                              |
| P4-02 | `feat/p4-release`    | Release pipeline: Changesets versioning and changelog, a release workflow that publishes from CI only with npm provenance (dry-run until the user enables it), macOS run before release                                                                                                         |
| P4-03 | `feat/p4-benchmarks` | Benchmark runner: sample PRDs in `benchmarks/` (e-commerce plus two more sizes), a runner that drives a full project and records time, cost, approvals, PRs and outcome; fake-agent CI mode; results page format. Real runs with the user                                                       |
| P4-04 | `docs/p4-security`   | Security review against §1.13 (each threat, its control, its test), dependency and licence audit, fixes; `SECURITY.md` (reporting), `PRIVACY.md` (local-only, no telemetry, field list if any opt-in)                                                                                           |
| P4-05 | `docs/p4-community`  | `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, issue and PR templates, role and skill contribution guide, public roadmap, `docs/getting-started.md`, `TRADEMARKS.md` (draft for the user's check)                                                                                                     |
| P4-06 | `docs/p4-readme`     | The README, to an industry standard: the office hero image and a 2-minute demo GIF (with the script to record it), what it is, quick start per OS, the four approvals, architecture diagram, security model, "free; AI usage billed to your own account" (§1.19), badges, contributing, roadmap |
| P4-07 | —                    | With the user: the real-agent runs (Phase 1 2–8, Phase 2), usability sessions, real-Mac budget check, real benchmark runs and published results; fixes as separate PRs                                                                                                                          |
| P4-08 | —                    | Gate: name/trademark/licence confirmed by the user → v1.0.0 published from CI with provenance                                                                                                                                                                                                   |

P4-06 comes after P4-01 and P4-02 so the README's install instructions are the real ones.

## 4. Design decisions to make in this phase (ADRs)

- **Packaging** (P4-01): one published `kdsah-hq` package that bundles the workspace packages (the
  private `@kdsah-hq/*` stay internal) versus publishing each scoped package. Suggested: one package,
  bundled, with native modules (`node-pty`, the SQLite driver, the keychain) as real dependencies so their
  prebuilt binaries install (the bare-Linux CI job already proves that).
- **Benchmarks** (P4-03): what is measured and how results are published (a results file in the repo per
  release, linked from the README).

## 5. Definition of done (per task, as before)

Plan file per task; `pnpm lint && pnpm typecheck && pnpm test && pnpm test:scenario` (and `pnpm build &&
pnpm test:e2e` for UI or packaging); an independent review; CI green on the three PR jobs; macOS before
the release.

## 6. Found in the user's first local run (2026-12-07/08)

Fixed and merged: the CLI opens the browser (#99, ADR 0068); sbx hooks without Node, on the VM's paths
(#100, ADR 0069); the repository step needs a token and the wizard says why agents wait (#101, ADR 0070);
the lead is Deepak, other agents' names vary per project (#102, ADR 0071, the user's choice).

Open, to be done with P4-04 (security review) before sbx is used for real work:

- **sbx git rules.** HQ's git hooks cannot run in the VM. Running them on the host inside the agent's
  clone (#103, closed) would let the agent run code on the host through its own `.git/config`
  (`core.fsmonitor`, textconv, `trailer.*.cmd`, signature checking). Plan: enforce the author,
  `HQ-Task` and secret rules on a PR's commits in a fresh checks clone on the host (the safe pattern of
  `checks/clone.ts`); VM hooks only give early feedback. Until then sbx is not ready; Lite is.
- **Host git in agent clones.** `skills/deliver.ts` runs `git ls-files` in the agent workspace on
  re-provision, which reads the index (an sbx agent's `core.fsmonitor` would run on the host). Audit
  every host-side git command in agent clones and remove or harden them.
- **CI office fps (software GPU).** The floor of 24 failed on several runs on 2026-12-07 (17–19) while
  GitHub Actions was degraded, then passed on re-runs; the user chose to keep the test as it is.

Found later in the same run (Lite), all fixed and merged on 2026-12-08:

- **Pause and resume (#105, ADR 0073).**
  - A pause did not stop the agents. It now stops them.
  - A decision sent to the lead while paused was never delivered after the resume. A live, idle lead
    with unread messages now gets the nudge.
  - Resume brings back the agents that have work at once.
  - After an HQ restart, an agent whose Lite session ended with HQ now comes back at once instead of
    after the watchdog window.
- **Needs you attention (#106, ADR 0074, OQ-35, the user's request).** The "Needs you" counter and the
  sidebar badge pulse when a new item arrives.
- **Lost folder trust (#107, ADR 0075).** A Lite agent could wait at Claude Code's trust question because
  another Claude Code session rewrote `~/.claude.json` and dropped its entry. HQ now restarts it, which
  writes the entry again.
- **Windows test flake (ADR 0047), root cause found and fixed 2026-12-09 (no test weakened).**
  - Tests that clone or fetch from a local bare `remote.git` start `git-upload-pack`. When its
    `git` parent dies mid-transfer, it lives on for hours inside the test's temp folder.
  - Its parent is gone, so the cleanup's process list never showed it, and the folder stayed busy
    (`EBUSY` or `EPERM`).
  - It failed about half the runs of `task-flow.test.ts` locally, on master too, and twice in a row
    on CI for #118.
  - Fix: the test cleanup ends the processes whose command line names that test's own temp folder,
    then retries. After the fix it failed 0 of 6 runs.
  - The product never starts upload-pack: real remotes are https.

## 7. Less approval friction (the user's requests, 2026-12-09)

1. **Passkey window (OQ-36, ADR 0082).** Done, merged in #118 (2026-12-09).
   - Settings has "How often to ask for the passkey": every time, 15 min, 1 h, 8 h or never.
   - Covered by unit tests (window, never, tamper, add-passkey) and an HTTP test (the local token alone
     cannot switch it off; never is audited).
2. **Office v2, next.** The office itself, not only the avatars, made like the user's reference:
   - a 3/4 view with thick walls;
   - a floor per room, many props, name pills with icons, a corridor;
   - our colours (no purple), the spec's seven rooms.
3. **Autopilot merge (OQ-37)**, then **questions to the lead first (OQ-38)**.

## 8. Office v2: the rooms themselves (the user's request, 2026-12-09)

The user found that R1 to R6 changed the avatars, the top bar and the panels, but the rooms still look
flat and empty next to their reference.

**The user's choices:**

- Our own colours in the reference's style. No purple. Light and dark.
- The spec's seven rooms. No game or chill zone.

The art is our own, drawn in code like R1. Nothing is copied from the image.

**What changes** (layout, seats, paths and the belt stay as they are, so behaviour and tests keep holding):

1. **Walls in 3/4 view (V1).**
   - A wall row shows its top edge and a tall face (a wainscot band, skirting, light trim).
   - North walls carry windows and wall lights.
   - Doors become openings with a frame and a threshold.
   - The static layer draws them once, at cache resolution 2.
2. **Floors per room (V1).**
   - Warm planks with grain and seams on the dev floor and in Review.
   - Large tiles with grout in QA and Security.
   - Carpet with a woven texture and a border in the war room and at your desk.
   - Polished stone in the corridor.
   - All of it with a deterministic per-tile variation.
3. **Props per room (V2), drawn in R1's mask style at 2x:**
   - **War room:** a meeting table with chairs, and a wall screen that shows the milestone chart.
   - **QA lab:** test benches with screens and a device rack.
   - **Security:** a server rack with lights and a locked cabinet.
   - **Review:** a reading desk, bookshelves and a lamp.
   - **Your desk:** a desk with two monitors, a bookshelf and a rug.
   - **Chai lounge:** a counter with a chai urn and cups, a fridge, a sofa, a low table and a water
     cooler.
   - **Dev floor:** pods with plants and desk clutter.
   - **Everywhere:** bigger plants and wall art.
4. **Room name pills with icons (V3).**
   - Each room gets a pill in screen space with a pixel icon and the localised name (one texture, like
     the tags).
   - Speech bubbles for talk and questions above agents use the same pill look.
5. **Light and depth (V3).**
   - A soft drop shadow under furniture and people.
   - Window light patches on the floors.
   - The dark theme dims the lights. Reduced motion keeps everything still.

**Tasks** (one PR each: design check against the reference, both themes, fps budget kept, all 5 CI jobs):

- V1: walls and floors.
- V2: room props.
- V3: name pills, bubbles, light and shadow.

**Budgets:** the office fps floor and first-load size stay as they are. New art goes into the cached
static layer or the shared atlas, never one texture per object.

**Status:**

- V1 walls and floors: done, merged in #119 (ADR 0083).
- V2 room props: done, merged in #120 (ADR 0084).
- V3 name pills with icons, shadows and daylight: done, merged in #121 (ADR 0085).

Office v2 done. Speech bubbles keep their R4 art for now.

**Autopilot merge (OQ-37, ADR 0086):** done, merged in #122.

**Questions to the lead first (OQ-38, ADR 0087):** done, merged in #123.

**Office v2 V4, bubbles and pills (ADR 0088):** done, merged in #124. The user put the 3D office idea on hold until the redesign is finished.

Sections 7 and 8 are complete (2026-12-09).

**Lead chat (OQ-39, ADR 0089), the user's request of 2026-12-10:** in `feat/lead-chat`.

Stopped at: lead chat implemented; next, its PR. Then the user chooses: the 3D office prototype (on hold) or P4-01 (npm, needs the user's approval).
