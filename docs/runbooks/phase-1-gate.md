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
- [ ] CI green on the three PR jobs (Ubuntu, Windows, bare Linux). The repository is public, so the
      runners cost nothing, and `master` requires all three before a merge.
- [ ] The manual **macos** workflow (Actions → macos → Run workflow) green on `master` (ADR 0013).

## 2. Before the real run (with you)

You need: a Claude subscription (Claude Code signed in), an OpenAI account (Codex signed in), a GitHub
account, a GitLab account (gitlab.com; OQ-12), Docker Sandboxes for the sbx runs, and the HQ checkout
built from `master` (`pnpm install && pnpm build`). HQ is not published to npm yet: **never run
`npx kdsah-hq`** (it would download whatever is published under that name). Use the checkout:

```bash
HQ=/path/to/kdsah-hq                       # the built checkout
hq() { node "$HQ/packages/cli/dist/bin.js" "$@"; }
gate() { node "$HQ/packages/daemon/dist/testing/gate-run.js" "$@"; }
```

1. Two empty test repositories with one commit on `main`: `kdsah-gate` on GitHub and on GitLab, each
   cloned locally with its **https** (or SSH) remote.
2. Tokens, least privilege (§1.11):
   - GitHub: a fine-grained token for that one repository — Contents and Pull requests read/write,
     Administration read/write (branch protection).
   - GitLab: a project access token for that project — role Maintainer, scope `api`.
3. sbx: `sbx login`, then `sbx policy init deny-all` (ADR 0019 — `balanced` would let every sandbox
   reach common development domains). Check with `sbx policy ls` that no global allow rule is listed
   beyond what you added on purpose.
4. `hq doctor` — every required check ok (tmux 3.2+ on macOS/Linux, keychain, git, Node).

## 3. The eight runs

| #   | CLI         | Provider | Sandbox | Agent id     | Task   | File              |
| --- | ----------- | -------- | ------- | ------------ | ------ | ----------------- |
| 1   | Claude Code | GitHub   | Lite    | `cc-gh-lite` | M1-T01 | `src/hello-1.txt` |
| 2   | Claude Code | GitHub   | sbx     | `cc-gh-sbx`  | M1-T02 | `src/hello-2.txt` |
| 3   | Claude Code | GitLab   | Lite    | `cc-gl-lite` | M1-T03 | `src/hello-3.txt` |
| 4   | Claude Code | GitLab   | sbx     | `cc-gl-sbx`  | M1-T04 | `src/hello-4.txt` |
| 5   | Codex       | GitHub   | Lite    | `cx-gh-lite` | M1-T05 | `src/hello-5.txt` |
| 6   | Codex       | GitHub   | sbx     | `cx-gh-sbx`  | M1-T06 | `src/hello-6.txt` |
| 7   | Codex       | GitLab   | Lite    | `cx-gl-lite` | M1-T07 | `src/hello-7.txt` |
| 8   | Codex       | GitLab   | sbx     | `cx-gl-sbx`  | M1-T08 | `src/hello-8.txt` |

Each run has its own agent, task and file, so runs in the same repository never share a file or a lock
(ADR 0023) and their branches never conflict. For each run:

1. In the test repository: `hq` → note the project id. The first time only: `hq passkeys add` opens
   HQ's passkey page in your browser; add a passkey there (Windows Hello, Touch ID or a security key).
   Agents start only after one exists (ADR 0011). Note which browser you used and that the page opened
   as `localhost` (first real check of the page on a real browser and authenticator).
2. Connect the repository token (once per provider). The token is read without echo and piped, so it
   never lands in shell history or a process list; the OS keychain is the only place it is kept:
   ```bash
   read -rs TOKEN && printf '%s' "$TOKEN" | node -e '
     const fs = require("fs"), os = require("os"), path = require("path");
     const home = process.env.KDSAH_HQ_HOME || path.join(os.homedir(), ".kdsah-hq");
     const d = JSON.parse(fs.readFileSync(path.join(home, "daemon.json"), "utf8"));
     const secret = fs.readFileSync(0, "utf8");
     fetch("http://127.0.0.1:" + d.port + "/api/accounts", {
       method: "POST",
       headers: { authorization: "Bearer " + d.localToken, "content-type": "application/json" },
       body: JSON.stringify({ provider: "github", kind: "pat", label: "kdsah-gate", secret }),
     }).then(async (r) => console.log(r.status, (await r.text()).slice(0, 200)));
   '; unset TOKEN
   ```
   (GitLab: `provider: "gitlab"`; a self-hosted instance adds `baseUrl`.)
3. Stop HQ, seed the run's agent and task (the row's values), start HQ again:
   ```bash
   hq stop
   gate seed --project <id> --agent cc-gh-lite --cli claude-code --sandbox lite \
     --role backend-dev --task M1-T01 --title "Add src/hello-1.txt" --files src/hello-1.txt
   hq
   ```
4. Sign the agent in when its CLI asks (the sign-in queue, `GET /api/projects/<id>/signin-queue`, names
   the agent; attach to its terminal and log in). Claude Code's folder-trust question is answered by HQ
   (OQ-14); confirm it did not appear — on Windows check the entry in `~/.claude.json` uses forward
   slashes.
5. Wait for the agent to open its PR/MR. HQ records `pr.opened`. If the agent could not start (the daemon
   log says why, e.g. its CLI was not found), it stays offline: fix the cause, then `hq stop`,
   `gate revive --project <id> --agent <agent>`, `hq`.
6. Record the evidence: `gate evidence --project <id> > gate-run-<n>.json`. It holds the agents,
   tasks, PR events, denials and blocked requests — no secrets. Note the PR/MR URL.
7. Spot checks while it runs: in Lite, `HTTPS_PROXY` is set in the agent's session and a fetch of an
   unlisted domain is refused; in sbx, `sbx policy ls <sandbox>` lists only the agent's allowlist plus
   `localhost:<port>`.

## 4. Sign-off

- [ ] Eight PR/MR URLs and eight evidence files, one per row above.
- [ ] Anything that differed from the docs-based contract fixtures (OQ-10) replaced with the recorded
      shape, in a follow-up PR.
- [ ] You change "Current phase" in CLAUDE.md. Until then Phase 1 is not passed.
