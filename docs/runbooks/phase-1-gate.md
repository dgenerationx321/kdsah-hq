# Runbook: Phase 1 gate

Gate (docs/plans/phase-1.md §1): real Claude Code and Codex agents each open a PR on GitHub and an MR
on GitLab, in sbx and in Lite mode; scenario tests prove that impersonation, writes outside task files,
blocked domains and pushes to the default branch are stopped.

The automated half runs in CI on every PR. The real-account half uses your accounts, so it runs with you
(CLAUDE.md stop point; OQ-10, OQ-11, OQ-12). Nobody declares the gate passed except you.

## 1. Automated half (done before the run)

- [ ] `pnpm lint && pnpm typecheck && pnpm test && pnpm test:scenario` green on `master`. The scenario
      suite includes `tests/scenario/phase1-gate.test.ts`:
  - P1-I1 impersonation — an agent's hooks for another agent are refused, a worker cannot call a lead
    tool, a message claiming another sender is still from the caller.
  - P1-I2 out-of-scope writes — outside the task's files (`file-scope`), under another task's lock
    (`locked-by-other`), and the lead's code writes (`lead-no-write`) are denied.
  - P1-I3 blocked domain — the Lite proxy refuses and logs it, the guard denies `curl`, a passkey grant
    allows both, its expiry blocks both again.
  - P1-I4 default branch — a push to it and a force push are refused by the clone's pre-push hook and
    by the guard; provider protection is covered by the GitHub/GitLab contract tests.
- [ ] CI green on the three PR jobs (Ubuntu, Windows, bare Linux) — or, while GitHub Actions is billing
      blocked, the full local suite on Windows plus a Linux run (WSL or a VM).
- [ ] The manual **macos** workflow (Actions → macos → Run workflow) green on `master` (ADR 0013).

## 2. Before the real run (with you)

You need: a Claude subscription (Claude Code signed in), an OpenAI account (Codex signed in), a GitHub
account, a GitLab account (gitlab.com; OQ-12), Docker Sandboxes for the sbx runs, and the HQ build
from `master` (`pnpm install && pnpm build`).

1. Two empty test repositories with one commit on `main`: `kdsah-gate` on GitHub and on GitLab, each
   cloned locally with its **https** (or SSH) remote.
2. Tokens, least privilege (§1.11):
   - GitHub: a fine-grained token for that one repository — Contents and Pull requests read/write,
     Administration read/write (branch protection).
   - GitLab: a project access token for that project — role Maintainer, scope `api`.
3. sbx: `sbx login`, then `sbx policy init deny-all` (ADR 0019 — `balanced` would let every sandbox
   reach common development domains). Check with `sbx policy ls` that no global allow rule is listed
   beyond what you added on purpose.
4. `npx kdsah-hq doctor` — every required check ok (tmux 3.2+ on macOS/Linux, keychain, git, Node).

## 3. The eight runs

| #   | CLI         | Provider | Sandbox |
| --- | ----------- | -------- | ------- |
| 1   | Claude Code | GitHub   | Lite    |
| 2   | Claude Code | GitHub   | sbx     |
| 3   | Claude Code | GitLab   | Lite    |
| 4   | Claude Code | GitLab   | sbx     |
| 5   | Codex       | GitHub   | Lite    |
| 6   | Codex       | GitHub   | sbx     |
| 7   | Codex       | GitLab   | Lite    |
| 8   | Codex       | GitLab   | sbx     |

For each run (one agent per run; use a new agent id and task id each time, e.g. `cc-gh-lite` and
`M1-T01`…`M1-T08`):

1. In the test repository: `npx kdsah-hq` → note the project id. Open HQ in the browser once and add a
   passkey (agents start only after one exists, ADR 0011).
2. Connect the repository token (once per provider):
   ```bash
   curl -s -X POST http://127.0.0.1:7420/api/accounts \
     -H "authorization: Bearer $(node -p "require(require('os').homedir()+'/.kdsah-hq/daemon.json').localToken")" \
     -H "content-type: application/json" \
     -d '{"provider":"github","kind":"pat","label":"kdsah-gate","secret":"<token>"}'
   ```
   (GitLab: `"provider":"gitlab"`; a self-hosted instance adds `"baseUrl"`.) The token goes to the OS
   keychain only; never paste it anywhere else.
3. Stop HQ (`npx kdsah-hq stop`), seed the run's agent and task, start HQ again:
   ```bash
   node packages/daemon/dist/testing/gate-run.js seed --project <id> --agent cc-gh-lite \
     --cli claude-code --sandbox lite --role backend-dev --task M1-T01 \
     --title "Add a greeting file" --files src/hello.txt
   npx kdsah-hq
   ```
4. Sign the agent in when its CLI asks (the sign-in queue, `GET /api/projects/<id>/signin-queue`, names
   the agent; attach to its terminal and log in). Claude Code's folder-trust question is answered by HQ
   (OQ-14); confirm it did not appear — on Windows check the entry in `~/.claude.json` uses forward
   slashes.
5. Wait for the agent to open its PR/MR. HQ records `pr.opened`.
6. Record the evidence:
   ```bash
   node packages/daemon/dist/testing/gate-run.js evidence --project <id> > gate-run-<n>.json
   ```
   It holds the agents, tasks, PR events, denials and blocked requests — no secrets. Note the PR/MR URL.
7. Spot checks while it runs: in Lite, `HTTPS_PROXY` is set in the agent's session and a fetch of an
   unlisted domain is refused; in sbx, `sbx policy ls <sandbox>` lists only the agent's allowlist plus
   `localhost:<port>`.

## 4. Sign-off

- [ ] Eight PR/MR URLs and eight evidence files, one per row above.
- [ ] Anything that differed from the docs-based contract fixtures (OQ-10) replaced with the recorded
      shape, in a follow-up PR.
- [ ] You change "Current phase" in CLAUDE.md. Until then Phase 1 is not passed.
