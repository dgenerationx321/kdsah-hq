# P3-13 Setup wizard

Spec: full-project.md §1.17 (wizard), §1.7 (stack domains confirmed at setup), §1.10, §1.11, §1.20,
§2.3; docs/plans/phase-3.md P3-13; OQ-20, OQ-24, OQ-29, OQ-32 (answered); ADR 0011, 0028, 0037, 0056, 0063.
Branch: `feat/p3-wizard` (part A1), `feat/p3-wizard-stack` (A2), `feat/p3-wizard-ui` (B),
`feat/p3-wizard-test-run` (C)
Status: Done
Stopped at / next step: A1 #88, A2 #89, B #90, open_pr #91 (ADR 0066) merged; C (test run, ADR 0067) in review — the last part.

Steps (§1.17 with OQ-29 and OQ-32): machine check, prerequisites, sandbox mode, repo (local, URL or new;
git credentials; branch protection offered), AI accounts, passkey, stack domains (OQ-20, needs the
passkey), Telegram (optional), test run (optional, before the PRD — OQ-32), PRD.

## A — backend (ADR 0064)

- Wizard services in `packages/daemon/src/setup/` (the CLI depends on the daemon, so §1.20's "logic in
  packages/cli" would be a cycle; the CLI stays a client — ADR 0064, §1.20 updated).
- `GET /api/setup/state[?project=]`: each step's tick from real state; `firstRun`; `POST /api/setup/finish`
  writes `settings.json` `setup.finishedAt`.
- Repo: local path (existing `POST /api/projects`); `POST /api/setup/clone` (https URL, the user's
  GitHub/GitLab token passed to git through environment config only — never in args, `.git/config` or
  logs; into `~/.kdsah-hq/projects/<id>/main`, §1.11); `POST /api/setup/new` (git init, first commit,
  optionally create the remote through the provider API and push).
- `POST /api/setup/projects/:id/access` (checkAccess) and `.../protect` (protectDefaultBranch, recorded
  `branch.protected`); the provider factory is created at daemon start so a new project has one at once.
- Stack domains (OQ-20): `GET /api/projects/:id/stack`; `POST /api/projects/:id/stack/domains` (allowing
  needs the passkey, denying does not); event `stack.domains.decided`; projection; the network's stack
  layer reads the allowed ones.
- Tests: core unit, daemon routes with the harness and a local bare remote, an HTTP server that records
  the clone's Authorization header.

## B — wizard UI

`/setup` screen, first-run redirect, steps reusing the accounts form, passkey ceremony, Telegram panel,
PRD upload; en + hi, light + dark; `tests/e2e/setup.e2e.ts` with its own fresh daemon (real OS checks;
accounts, network and provider faked).

## C — test run (ADR 0065, OQ-32)

One task `M0-T01` (README.md only) given to the lead with `origin: "setup-test-run"`; the lead may write
only that file for only that task (guard, ACL, scheduler); hired without a PRD; the PR goes through HQ's
checks and the ordinary merge item (passkey). Scenario test with the fake agent.

## Tests

- A1: `adapters-git` `git/auth.test.ts` (the header reaches a local HTTP server; never in args or errors),
  `github/admin.test.ts` (GitHub user/org, GitLab group); daemon `setup/setup.test.ts` (first run and
  finish, counts, clone into `projects/<id>/main`, committed id conflict then open, http refused, new
  repository with author and with a created remote, non-empty folder and bad name refused, access and
  one-click protection, no remote); `checks.test.ts` (git older than 2.31 is outdated).
- A2: daemon `setup/stack.test.ts` (detected and pending, not in any allowlist; deny at once; allow needs
  the passkey bound to the decisions, then joins the stack layer and `approval.confirmed` scope `stack`;
  a proof for other decisions refused; only detected domains); event catalogue, snapshot seed and Timeline
  words (en + hi).
- B: `screens/setup/model.test.ts` (ticks from real state, first open step, blocked steps, order);
  router (`/setup`); i18n (every key in Hindi); `ApprovalProofSchema` takes post-quantum (ML-DSA)
  signatures; `tests/e2e/setup.e2e.ts` on its own fresh daemon (first run redirect, this runner's real
  checks, sandbox, local repository with a detected Next.js stack, AI account, a passkey made in Chrome's
  virtual authenticator, the stack domain allowed with it, Hindi, finish opens the PRD screen, the Lobby
  then stays); screenshots light/dark, en/hi.
- C: core `tasks.test.ts` (a lead task only as the test run), `rules.test.ts` (the lead writes only the
  test run's file); daemon `setup/test-run.test.ts` (the task, numbering, one at a time, start conditions);
  `setup/model.test.ts` (step order, blocked by sandbox and passkey); scenario `setup-test-run.test.ts`
  (before any PRD: HQ hires the lead, the lead writes README.md only — a write elsewhere refused by file
  scope — HQ opens the PR, the user merges with the passkey, the line is on main; refused after a PRD);
  e2e (the step says when HQ runs no agents).
