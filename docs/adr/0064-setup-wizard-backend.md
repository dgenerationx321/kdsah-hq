# ADR 0064: The setup wizard's backend — where it lives, connecting a repository, HQ's own git auth

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-13 (docs/plans/p3-13-setup-wizard.md)

## Context

§1.17 lists the wizard's steps; OQ-29 adds the passkey step, OQ-20 the stack-domain confirmation and
OQ-32 the test run's place (before the PRD, optional). §1.11 has three repository entry points: a local
repository, a pasted URL that HQ clones to `~/.kdsah-hq/projects/<id>/main`, and a new repository HQ
creates "with the user's permission (`gh repo create` / `glab repo create`)". §1.20 puts the wizard's
backend in `packages/cli`. Open technical points: how HQ authenticates its own clone and push without the
token leaking, how a repository is created when `gh`/`glab` are optional (ADR 0020/0021), how the UI knows
a first run, and where the code lives.

## Decision

1. **Where.** The wizard's services are in `packages/daemon/src/setup/` (`state.ts`, `repo.ts`, beside the
   existing `checks.ts`) and its routes in `http/routes/setup.ts`. `packages/cli` depends on the daemon,
   so the daemon cannot import the CLI; the CLI stays a client (`doctor` already uses the daemon's
   checks). §1.20 updated.
2. **State, not stored progress.** `GET /api/setup/state[?project=]` reads what is really done — the
   sandbox mode, projects, AI accounts, repository tokens, the passkey, Telegram, the project's uploaded
   documents — with no probes or provider calls. `firstRun` is true until `POST /api/setup/finish` writes
   `settings.json` `setup.finishedAt`, except on a machine already set up through the CLI (a sandbox mode,
   a passkey and a project), which is never sent into the wizard.
3. **HQ's own git authentication.** The user's GitHub or GitLab token reaches git only through
   environment-scoped config (`GIT_CONFIG_COUNT`, `http.<origin>/.extraHeader: Authorization: Basic …`,
   user `x-access-token` / `oauth2` as for the agents' helper), over https only, and only to the token's
   own host (github.com, or the GitLab account's instance) — a pasted address or an API answer on another
   host, or over http, is refused. The user's own credential helpers are switched off for the call, the
   host-scoped one too (`credential.<origin>.helper=`, what `gh auth setup-git` writes), and redirects
   are not followed (`http.followRedirects=false`), so the header goes nowhere else
   (`gitAuthEnv`, `noCredentialHelper` in adapters-git). The token is never in the arguments, never in
   `.git/config`, and `origin` stays the clean https address. This needs git 2.31: the setup check now
   requires it (§1.17 step 2).
4. **Clone.** `POST /api/setup/clone { url, accountId?, onRemoteExists? }`: https or SSH addresses (SSH is
   cloned over https), plain http refused. The token is `accountId` (a token for every project) or the
   newest one for the host; a public repository needs none. The clone is made in a staging folder under
   `~/.kdsah-hq/projects/`, then moved to `projects/<id>/main` — `<id>` is the committed `project.json`'s
   id when this machine has not seen it, else a new one named after the repository (the registry now
   takes a name and id for such folders, whose name `main` means nothing). A remote or committed id that
   is already a project here is the same 409 as a second local copy (§1.4); the same remote is answered
   before anything is cloned, and a copy that does not become a project is removed. HQ does not pull this clone
   after merges; like a local repository, it is the user's working copy.
5. **New repository.** `POST /api/setup/new { parentDir, name, author?, remote? }`: `<parentDir>/<name>`
   (new or empty), `git init` on `main`, a README and a first commit; `author` is used for that commit only
   when git has no identity (nothing is written to git config; without either, a plain refusal says how to
   set it). With `remote`, the repository is created through the provider's API with the user's token —
   `POST /user/repos` or `/orgs/{owner}/repos` (GitHub), `POST /projects` in the named group or the
   token's namespace (GitLab) — and `main` is pushed (§1.11 updated: not `gh`/`glab`). A failed push names
   the repository already created. Then it is registered like any local repository.
6. **Access and protection.** `POST /api/setup/projects/:id/access` returns the token's access
   (`checkAccess`); `POST /api/setup/projects/:id/protect` turns on the provider's protection of the
   default branch (§1.11 "wizard offers one click"), as the user's own action; it only narrows, so no
   passkey, and it is logged. The provider factory is now built once at daemon start and shared by the
   agents' wiring and these routes, so a just-registered project has a provider at once.
7. **Tests** use local bare repositories and fake providers only (`StartDaemonOptions.providers`,
   `allowLocalRemotes` — tests only, never set by `main.ts`); the header and its absence from arguments
   and errors are tested against a local HTTP server.

## Consequences

- The stack-domain confirmation (OQ-20) and the test run (OQ-32) are later parts of P3-13 (their own
  ADRs or sections), as is the wizard UI.
- Creating repositories or protecting branches needs a token with those rights (fine-grained: Contents,
  Pull requests, Administration); the provider's refusal is shown with its fix.
