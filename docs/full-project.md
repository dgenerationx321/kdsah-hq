# KDSah-HQ — Full Project Spec (v1)

As of 2026-11-30 · Author: Kumar

This single file is the complete spec for building KDSah-HQ v1. Claude Code reads it together with `CLAUDE.md` at the repo root.

- **Part 1 — HLD:** architecture, decisions, flows, design.
- **Part 2 — LLD:** contracts, schemas, algorithms, config files.
- **Part 3 — Build guide:** repo setup, working method, phase prompts, definition of done.

Authority if anything disagrees: Part 1 > Part 2 > code.

## Contents

- Part 1 — HLD: 1.1 Overview · 1.2 v1 decisions · 1.3 System architecture · 1.4 Multi-project daemon · 1.5 Data model · 1.6 Agent runtime · 1.7 Network access · 1.8 Team MCP tools and hooks · 1.9 Orchestration flow · 1.10 Roles, skills and knowledge · 1.11 Git providers and repo workflow · 1.12 Reliability and coordination safeguards · 1.13 Security and threat model · 1.14 Cost tracking and budgets · 1.15 UI/UX and design system · 1.16 Performance and scalability · 1.17 Setup, onboarding and CLI · 1.18 Notifications: Telegram · 1.19 Open source, licensing and release · 1.20 Monorepo structure and tech stack · 1.21 v1 roadmap · 1.22 Risks and open questions
- Part 2 — LLD: 2.1 State machines · 2.2 Package interfaces · 2.3 HTTP and WebSocket API · 2.4 MCP tool schemas · 2.5 Scheduler and recovery algorithms · 2.6 Config files and agent workspace · 2.7 Core skill example: lead-planning · 2.8 Errors, logging and testing
- Part 3 — Build guide: 3.1 Repo setup · 3.2 Working method · 3.3 Phase prompts · 3.4 Definition of done

---

# Part 1 — HLD

## 1.1 Overview

KDSah-HQ is an open-source, local-first headquarters where a user hands a PRD and a repo to an AI lead, approves the team it proposes, and watches agents build the product in a game-like office.

**v1 goal:** one user, one repo, one PRD → team proposal → PRs merged, all visible in a living office. The architecture is ready from day one for many projects, more providers and plugins.

Design principles:

- **Propose, don't act.** Agents propose plans, teams and risky actions. HQ code executes them. The user approves.
- **Enforce, don't ask.** Permissions live in code and hooks, never only in prompts.
- **Deterministic core, LLMs at the edges.** Scheduling, locks, gates and progress are code. LLMs plan, build and review.
- **Everything is an event.** One append-only log feeds the office, dashboard, cost meter and crash recovery.
- **Local-first and private.** Everything runs on the user's machine. Only model calls and git traffic leave it.
- **Playful, not sloppy.** Game feel in the office, clarity in the data views.

Inspired by [jsmastery-pro/jsm-hq](https://github.com/jsmastery-pro/jsm-hq) (MIT). Patterns are reused; any copied code keeps its MIT notice, and none of its name or branding is used.

## 1.2 v1 decisions

| Area          | v1 decision                                                                     | Later                                   |
| ------------- | ------------------------------------------------------------------------------- | --------------------------------------- |
| Name          | KDSah-HQ, npm package `kdsah-hq` (availability to confirm)                      | —                                       |
| Git providers | GitHub and GitLab (incl. self-hosted GitLab) behind one `GitProvider` interface | Bitbucket                               |
| Sandbox       | Two modes: Docker Sandboxes (sbx) and Lite mode (local, hook-enforced)          | Remote runners                          |
| Agent CLIs    | Claude Code and Codex CLI                                                       | Direct SDK runtime (API key only)       |
| Roles         | 7: Lead, PM, Frontend Dev, Backend Dev, QA gate, Security gate, Reviewer gate   | DevOps, DB, Designer, Docs, Performance |
| Design        | Cozy tycoon office + RTS command HUD; top-down office                           | Isometric office                        |
| Notifications | Telegram bot                                                                    | Slack, WhatsApp, email                  |
| Platforms     | macOS and Linux stable, Windows experimental                                    | Windows stable                          |
| Storage       | SQLite: one `global.db` + one `project.db` per project                          | Postgres/MySQL for hosted mode          |
| Control modes | Copilot (approve every change) and Autopilot (approve within limits)            | —                                       |
| License       | Apache-2.0 + TRADEMARKS.md (legal check pending)                                | —                                       |

## 1.3 System architecture

A single local daemon hosts the API, the Team MCP server and the hook receiver; a per-project core engine owns all state in an append-only event store; adapters isolate everything that changes outside our control.

```mermaid
flowchart TB
  subgraph Clients
    UI[Browser UI<br/>Office, HUD, dashboard]
    TG[Telegram bot<br/>Alerts with links]
    CLI[CLI<br/>npx kdsah-hq, setup wizard]
  end
  subgraph Daemon["Daemon · 127.0.0.1:7420 · one per machine"]
    API[HTTP + WS API]
    MCP[Team MCP server<br/>agent tools, per-agent tokens]
    HOOK[Hook receiver<br/>state, usage, guards]
    GS[Global scheduler<br/>cross-project limits]
  end
  subgraph Core["Core engine · one per project"]
    ES[(Event store<br/>append-only, SQLite WAL)]
    SCH[Scheduler + locks]
    PLN[Planner<br/>milestones, tasks, DAG]
    GATE[Gates<br/>checks, QA, Security, Review]
    WD[Watchdog + recovery]
    COST[Cost meter]
  end
  subgraph Adapters
    AA[Agent adapters<br/>Claude Code, Codex]
    SA[Sandbox adapters<br/>Docker sbx, Lite]
    GA[Git providers<br/>GitHub, GitLab]
  end
  AG[Agents in sandboxes<br/>one CLI + repo clone each]
  LLM[Claude / OpenAI APIs]
  GH[GitHub / GitLab]

  UI --> API
  TG --> API
  CLI --> API
  Daemon -->|commands, events| Core
  Core --> AA
  Core --> SA
  Core --> GA
  AA --> AG
  SA --> AG
  AG -->|MCP + hooks only| MCP
  AG -->|MCP + hooks only| HOOK
  AG --> LLM
  AG -->|git push| GH
  GA --> GH
```

Clients never touch agents directly, and agents never touch each other: every message, task and status change passes through the daemon and lands in the event store, which then drives the office, dashboard, cost meter and recovery.

## 1.4 Multi-project daemon

One daemon per machine runs every project; the browser shows a lobby plus one office per project.

**Lifecycle**

1. The first `npx kdsah-hq` starts the daemon on port 7420 and writes `~/.kdsah-hq/daemon.json` (pid, port, version, local token).
2. Any later run, in any folder, finds the daemon, registers or opens that folder's project, and opens the browser. No second server, no port clash.
3. A newer CLI than the running daemon offers a safe restart: agents stop at a checkpoint, the daemon restarts, migrations run, agents resume.

**Project identity.** On first run HQ mints a unique id (`shopkart-7f3a2c`) and saves it in `<repo>/.kdsah-hq/project.json`, which is committed. The id never comes from the folder name; jsm-hq derives it from the folder, so two folders with the same name collide. A second clone with the same remote triggers a prompt: open the existing project or create a new one.

**Global scheduler.** Projects share one machine and usually one AI account, so limits apply across all of them:

- Machine limit: maximum concurrent agents across all projects, suggested from detected RAM and CPU, user-adjustable.
- Account limit: maximum parallel agents per subscription account.
- Project priority and per-project pause/resume. A paused project stops its sandboxes and frees RAM.
- The lobby shows each project's status, agents, cost, and total machine usage.

| Resource                                                   | Scope                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------- |
| Agents, sandboxes, clones, agent tokens, events DB, budget | Per project                                                   |
| Git token                                                  | Per project (fine-grained) or one global token, user's choice |
| AI accounts, roles library, skills cache, global limits    | Shared                                                        |

```text
~/.kdsah-hq/
├── daemon.json
├── global.db
├── roles/            skills-cache/
└── projects/<project-id>/
    ├── project.db
    ├── logs/
    ├── checks/                 (HQ's checks clone at each PR head, ADR 0029)
    └── agents/<agent-id>/      (repo clone per agent)

<repo>/.kdsah-hq/project.json   (id + team config, committed)
```

## 1.5 Data model

The `events` table is the source of truth; every other project table is a projection that can be rebuilt from it. SQLite runs in WAL mode with prepared statements, accessed through Drizzle ORM so a hosted mode can switch to Postgres or MySQL.

**global.db**

```sql
CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, repo_root TEXT NOT NULL,
  remote_url TEXT, provider TEXT CHECK (provider IN ('github','gitlab')),
  status TEXT NOT NULL DEFAULT 'active', priority INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,          -- anthropic | openai | github | gitlab | telegram
  kind TEXT NOT NULL,              -- subscription | api_key | oauth | pat | bot_token
  label TEXT NOT NULL,
  secret_ref TEXT,                 -- pointer to OS keychain / sbx secret, never the secret
  base_url TEXT,                   -- self-hosted GitLab only (ADR 0007)
  project_id TEXT,                 -- a git token for one project (ADR 0010)
  created_at TEXT NOT NULL
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE schema_version (version INTEGER NOT NULL);
```

**project.db**

```sql
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, actor TEXT NOT NULL,      -- user | hq | <agent-id>
  agent_id TEXT, task_id TEXT, type TEXT NOT NULL,
  payload TEXT NOT NULL                       -- JSON
);
CREATE INDEX idx_events_task ON events(task_id, id);
CREATE INDEX idx_events_agent ON events(agent_id, id);
CREATE INDEX idx_events_type ON events(type, id);

CREATE TABLE agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
  cli TEXT NOT NULL, model_tier TEXT, sandbox_mode TEXT NOT NULL,
  account_id TEXT, status TEXT NOT NULL, token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL, stopped_at TEXT
);
CREATE TABLE milestones (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, position INTEGER NOT NULL,
  status TEXT NOT NULL, acceptance TEXT          -- JSON list of criteria
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, milestone_id TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT, role TEXT NOT NULL, assignee TEXT, status TEXT NOT NULL,
  needs TEXT, files TEXT, size INTEGER DEFAULT 1,   -- needs/files = JSON
  branch TEXT, pr_number INTEGER, rounds INTEGER DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, from_id TEXT NOT NULL,
  to_id TEXT NOT NULL, kind TEXT NOT NULL,   -- question | handoff | blocker | decision | info
  body TEXT NOT NULL, at TEXT NOT NULL, delivered_at TEXT
);
CREATE TABLE action_items (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, agent_id TEXT, task_id TEXT,
  title TEXT NOT NULL, body TEXT, status TEXT NOT NULL, resolution TEXT, at TEXT NOT NULL
);
CREATE TABLE pull_requests (
  number INTEGER PRIMARY KEY, task_id TEXT, branch TEXT NOT NULL,
  state TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE gate_runs (
  id TEXT PRIMARY KEY, pr_number INTEGER NOT NULL, gate TEXT NOT NULL,
  status TEXT NOT NULL, report TEXT, at TEXT NOT NULL
);
CREATE TABLE locks (
  pattern TEXT PRIMARY KEY, task_id TEXT NOT NULL, agent_id TEXT NOT NULL, acquired_at TEXT NOT NULL
);
CREATE TABLE usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL, task_id TEXT,
  model TEXT, input_tokens INTEGER, output_tokens INTEGER,
  cache_read INTEGER, cache_write INTEGER, usd_estimate REAL, at TEXT NOT NULL
);
CREATE TABLE snapshots (                      -- ADR 0002: projection snapshots for fast rebuild
  projection TEXT PRIMARY KEY, last_event_id INTEGER NOT NULL,
  version INTEGER NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL   -- state = JSON
);
CREATE TABLE schema_version (version INTEGER NOT NULL);   -- ADR 0002
```

**Event types (v1):** `project.created`, `project.paused`, `project.resumed` (ADR 0002), `prd.ingested`, `spec.approved`, `plan.created`, `team.proposed`, `team.approved`, `agent.hired`, `agent.state`, `task.created`, `task.assigned`, `task.status`, `message.sent`, `message.delivered`, `tool.used`, `handoff.written`, `pr.opened`, `gate.started`, `gate.passed`, `gate.failed`, `pr.merged`, `task.reverted`, `action.created`, `action.resolved`, `usage.recorded`, `budget.warning`, `ratelimit.paused`, `ratelimit.resumed`, `watchdog.stuck`, `emergency.stop`, `milestone.completed`, and (ADR 0007) `access.requested`, `access.granted`, `access.revoked`, `account.signin`, and (ADR 0018) `network.blocked`, `credential.issued`, and (ADR 0025) the lead's draft plan: `plan.milestone.drafted`, `plan.milestone.removed`, `plan.task.drafted`, `plan.task.revised`, `plan.task.removed` — nothing in a draft is scheduled; approval turns it into `plan.created` and `task.created` — and (ADR 0027) `tasks.prioritized` (the lead's `set_priority` order); (ADR 0035) a `teamProposals` projection keeps each proposal and whether it was approved or sent back, and `team.approved` may name the agents; (ADR 0041) `gate.reset` (an escalation decided: that gate's rounds start again) and `gate.cancelled` (a PR's open review runs ended); (ADR 0040) `milestone.ready` and `milestone.review.submitted` with a `milestoneReviews` projection; (ADR 0039) `spec.submitted` (the lead's spec waiting for approval 1) and a `spec` projection; (ADR 0036) `plan.change.drafted`, `plan.cancel.drafted` and `task.revised` carry changes to approved `todo` tasks through the same approval, held by the scheduler while they wait; (ADR 0030) `gate.started` also names the gate agent and the PR head, and a `gateRuns` projection keeps every run and report. `tool.used` carries the `PreToolUse` decision and rule id. (ADR 0065) `stack.domains.decided` records the user's decisions on detected stack domains, with a `stackDomains` projection; `approval.confirmed` scope `stack` comes first when one is allowed.

## 1.6 Agent runtime

Every agent is an official CLI (Claude Code or Codex) launched by HQ inside its own sandbox and workspace, wired to HQ through MCP and hooks.

**Adapter interface** (one per CLI, so new CLIs are plugins):

```ts
interface AgentAdapter {
  id: "claude-code" | "codex"; // + "fake" in scenario tests only (ADR 0001)
  generatedFiles: readonly string[]; // listed in .git/info/exclude; the CLI also reads .kdsah-hq-role.md (ADR 0014)
  skillsDir: string; // ".claude/skills" | ".agents/skills": where resolved skills are copied (ADR 0028)
  launchCommand(agent: Agent): string[];
  writeConfig(agent: Agent, workspace: string): Promise<void>;
  removeConfig?(agent: Agent, workspace: string): Promise<void>; // undo what lives outside the workspace (Claude folder trust, ADR 0022) // MCP entry, hooks, role file, skills
  parseUsage(transcriptPath: string, sinceOffset: number): { usage: Usage[]; nextOffset: number }; // ADR 0015
  isAuthError(signal: HookEvent | string): boolean;
  isRateLimited(signal: HookEvent | string): RateLimitInfo | null;
}
```

**Sandbox modes**

|              | Docker Sandboxes (sbx)                                                                | Lite mode                                              |
| ------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Isolation    | One microVM per agent                                                                 | Local process, own workspace folder                    |
| Requirements | sbx-supported OS (macOS 14+ Apple silicon, Windows 11, Ubuntu 24.04+ per Docker docs) | Any OS with Node 22+ and git                           |
| Network      | Deny-by-default policy, per-agent allowlist                                           | Not isolated; shown as a warning in the UI             |
| Secrets      | sbx proxy injects them; never inside the VM                                           | OS keychain; passed only to HQ, never to the agent env |
| Enforcement  | Hooks + VM boundary                                                                   | Hooks only (file scope, command denylist)              |
| Trust        | Hard boundary: for untrusted repos, PRDs and skills                                   | For your own trusted agents and repos (ADR 0011)       |

**Session host.** tmux on macOS and Linux, so agents survive a daemon restart; node-pty on Windows, where agents stop with the daemon and the UI says so. Terminal output is mirrored into `@xterm/headless` so a reopened drawer shows history instantly.

**Accounts and auth**

- Accounts are connected once in Settings and chosen per agent: Claude subscription, Claude API key, ChatGPT sign-in (Codex), or OpenAI API key.
- API keys and ChatGPT OAuth are stored once and reused by every agent.
- Claude subscription agents may need a first login in their own terminal; a guided "Sign in agents" queue opens each terminal in turn and ticks it green when done.
- Each agent card shows an auth chip; an expired login becomes an action item.
- Policy note: the CLI adapters run the user's own logged-in CLI. A future direct-SDK runtime uses API keys only; Anthropic's current terms are checked before release.

**Agent identity.** Each agent gets its own random token; HQ stores only its hash and derives identity from the token, never from a header. jsm-hq uses one shared project token plus an `X-HQ-Agent` header, which lets any agent impersonate the lead. Tokens rotate on agent restart; the browser token rotates on every daemon start.

**Waking an idle agent.** Full messages are never typed into a terminal. HQ queues them; an idle agent gets one short fixed nudge ("You have new messages — call check_inbox"), and a busy one receives them through its Stop hook.

## 1.7 Network access (website allowlist)

Every agent starts with no internet beyond what its role and stack need, and any extra website is a request the user approves in the Inbox.

**Allowlist layers** (merged per agent, most specific wins):

| Layer   | Example domains                                                                | Who sets it                                |
| ------- | ------------------------------------------------------------------------------ | ------------------------------------------ |
| Base    | AI provider endpoint for its CLI, the git host, package registries (npm, PyPI) | HQ, fixed                                  |
| Stack   | Docs and APIs of detected tools (e.g. nextjs.org, api.stripe.com)              | Stack registry, confirmed at setup (passkey; ADR 0065) |
| Role    | Security: vulnerability databases; QA: none extra                              | Role file                                  |
| Project | Company docs, staging URL                                                      | User, `.kdsah-hq/network.yaml` (committed) |
| Grant   | One domain for one agent, for a time or permanently                            | User, via `request_access`                 |

**Request flow.** An agent calls `request_access({ kind: "domain", value, reason })` → Inbox card shows agent, task, domain and reason → user picks allow for 1 hour, allow for this agent, allow for the project, or deny. Grants are events with expiry; expired grants are removed automatically. Network grants are never approvable from Telegram.

**Enforcement by mode**

- sbx: hard boundary. HQ writes the merged allowlist into the agent's sandbox network policy (deny-by-default: the global policy is `deny-all`) and updates it on every grant or expiry; after a restart it reads the sandbox's rules back and removes stale ones (ADR 0019). Agents reach HQ at `host.docker.internal:<port>`; their session variables go in through an owner-only env file, never a command line.
- Lite: best effort, shown as such in the UI. Agent processes run with an HQ-owned HTTP(S) proxy in their environment — one port per agent, so the log names the agent (ADR 0018) — that allows only listed domains and logs the rest as `network.blocked` events; `PreToolUse` also checks web-fetch tools and `curl`/`wget` commands against the list. A process that ignores proxy settings is not stopped, which is why Lite mode carries a warning.

**Visibility.** Settings → Network shows each agent's effective list with the layer each entry came from, plus a log of blocked requests (Lite proxy log; sbx where the policy reports it) with one-click "request on the agent's behalf". Domains that let data out easily (paste sites, file-sharing, generic webhooks) show a warning before approval.

```yaml
# .kdsah-hq/network.yaml
preset: balanced # strict: base + project + grants · balanced: + stack and role · open: everything (ADR 0017)
project:
  - docs.mycompany.com
  - staging.shopkart.in
roles:
  security-engineer: [osv.dev, nvd.nist.gov]
agents:
  ravi: [api.razorpay.com]
```

## 1.8 Team MCP tools and hooks

Agents talk to HQ only through the Team MCP server and lifecycle hooks; HQ checks every call against the caller's role before acting.

| Tool                                             | Who may call           | What it does                                                                     |
| ------------------------------------------------ | ---------------------- | -------------------------------------------------------------------------------- |
| `get_my_task`                                    | Workers (and the lead for the setup test run, ADR 0067) | Returns the assigned task, its files, acceptance criteria and handoff notes      |
| `set_my_status`                                  | All                    | Sets a short human-readable status shown in the office                           |
| `check_inbox`                                    | All                    | Returns undelivered messages, newest thread first                                |
| `send_message`                                   | All                    | Typed message (`question`, `handoff`, `blocker`, `decision`, `info`) in a thread |
| `write_handoff`                                  | Workers                | Structured handoff packet attached to the task and PR                            |
| `open_pr`                                        | Workers (and the lead for the setup test run) | HQ opens the PR/MR for the caller's task from its branch, with the user's token (ADR 0066) |
| `ask_user`                                       | All                    | Question to the user; becomes an action item. A teammate's question goes to the lead first, who answers it or passes it on (ADR 0087) |
| `escalate_question`                              | Lead                   | Passes a teammate's question to the user with the lead's note; the answer goes to the teammate (ADR 0087) |
| `request_access`                                 | All                    | Asks for a secret, domain or account; user grants in the Inbox                   |
| `read_plan`                                      | All                    | Milestones and tasks (read-only)                                                 |
| `list_workers`                                   | Lead                   | Team, roles, status and load                                                     |
| `create_milestone`, `create_task`, `update_task` | Lead                   | Edits the plan; HQ validates needs, files and roles                              |
| `propose_team`                                   | Lead                   | Team proposal JSON; HQ validates and sends it to the user                        |
| `set_priority`                                   | Lead                   | Reorders ready tasks; the scheduler still does the assigning                     |
| `submit_gate_report`                             | QA, Security, Reviewer | Pass/fail with findings for one PR                                               |
| `submit_spec`                                    | Lead                   | Sends the spec and its questions for approval 1 (ADR 0039)                       |
| `submit_milestone_review`                        | Lead                   | Sends a finished milestone's review for approval 4 (ADR 0040)                    |

Tools the lead never gets: create or stop agents, change budgets, grant network or secrets, merge to the default branch.

**Hooks**

| Hook               | HQ action                                                                                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SessionStart`     | Mark agent online, record session id                                                                                                                                                                           |
| `UserPromptSubmit` | Mark working                                                                                                                                                                                                   |
| `PreToolUse`       | Enforce: file scope from the task's `files` + locks, lead cannot write code, no push to the default branch, no force push, no reading secret files, network check for web tools, command denylist in Lite mode (full rule set: ADR 0009) |
| `PostToolUse`      | Record `tool.used` for the timeline and office animation                                                                                                                                                       |
| `Notification`     | Detect permission prompts, auth errors, rate limits                                                                                                                                                            |
| `Stop`             | Read new usage from `transcript_path`, deliver queued messages, mark idle                                                                                                                                      |
| `SessionEnd`       | Mark offline, release nothing until the watchdog decides                                                                                                                                                       |

## 1.9 Orchestration flow

The lead plans and proposes, deterministic code schedules and verifies, and the user approves at four points: spec, team and plan, merge, and milestone review.

```mermaid
flowchart TD
  A1[Connect repo + PRD<br/>project setup] --> A2[Lead reads PRD<br/>spec + questions]
  A2 --> A3{{USER: approve spec<br/>answer questions}}
  A3 --> A4[Lead: plan + team<br/>tasks + propose_team]
  A4 --> B4[HQ validates<br/>roles, RAM, limits, budget]
  B4 --> B3{{USER: approve team + plan<br/>edit or send back}}
  B3 -->|send back| A4
  B3 --> B2[HQ hires agents<br/>sandbox, clone, role, skills]
  B2 --> B1[Scheduler assigns<br/>deps done, locks free]
  B1 --> C1[Dev builds<br/>branch, PR, handoff]
  C1 --> C2[HQ checks<br/>lint, types, tests, build]
  C2 -->|fail| C1
  C2 --> C3[Gates in parallel<br/>QA, Security, Review]
  C3 -->|fail: max 3 rounds, then lead, then user| C1
  C3 --> C4{{USER: merge PR / MR}}
  C4 -->|more tasks| B1
  C4 -->|last task of milestone merged| D4{{USER: milestone review<br/>demo + preview}}
  D4 --> D3[Next milestone<br/>lead restarts with a summary]
  D3 --> B1
```

**Input.** The user gives a PRD — or a full project document with HLD and LLD (architecture, data model, contracts, algorithms) — or, for an existing project, a list of tasks to do in it (ADR 0038). The lead is a senior expert in whatever the project is (web, mobile, backend, data and AI, infrastructure, security, or anything else); it first classifies its input and says so in the spec. With a design, the design is the source of truth: the lead maps it to milestones, asks only about real gaps or contradictions, and each task names the sections it implements. With a PRD only, the lead designs the architecture and the key contracts in the spec (ADR 0025). With a task list, the existing code is the source of truth: the lead reads the repository first, writes a work brief (each list item understood, where it lands, questions) for approval 1, and every plan task names the list items it implements, so no item is dropped silently (ADR 0038).

At project creation HQ starts only the lead: once the user uploads the input (`POST /api/projects/:id/prd` — Markdown, PDF or pasted text), HQ hires and starts the lead, which reads it (a copy in its workspace's `.hq-input/`, never committed), writes the spec and sends it with `submit_spec`; the user approves it with answers to its questions, or sends it back (approval 1), and planning waits for that approval (ADR 0039). Every later agent comes from an approved team proposal, and the lead can re-propose mid-project (add a Security gate, retire an idle dev), which re-enters the approval step. After approval HQ reconciles the agents with the approved team on every scheduler pass: missing agents are hired (the user's names, else HQ's; the least-loaded account of their CLI) and started, `joinAt` agents once their milestone starts, and idle agents the team no longer needs are retired. Agents run where the user chose on this machine (`npx kdsah-hq sandbox sbx|lite`); until then no one is hired (ADR 0037, OQ-24).

**Team proposal** (sent by `propose_team`, validated before the user sees it):

```json
{
  "reason": "Cart, checkout and Stripe payments; FE and BE can run in parallel.",
  "agents": [
    {
      "role": "frontend-dev",
      "count": 1,
      "cli": "claude",
      "modelTier": "medium",
      "why": "Cart and checkout pages"
    },
    {
      "role": "backend-dev",
      "count": 2,
      "cli": "claude",
      "modelTier": "medium",
      "why": "Orders API and payment webhooks"
    },
    {
      "role": "qa",
      "type": "gate",
      "cli": "codex",
      "why": "Tests on every PR"
    },
    {
      "role": "security-engineer",
      "type": "gate",
      "cli": "claude",
      "joinAt": "M2",
      "why": "Payments arrive in M2"
    }
  ],
  "parallelMax": 3,
  "estimate": {
    "milestones": 3,
    "tokensByMilestone": ["low", "high", "medium"]
  }
}
```

Validation: roles must exist in the role catalog (a new role is flagged as custom for the user to review); agent count is capped by machine and account limits; the estimate is compared with the budget. The card offers Approve, Edit (count, CLI, model, names, remove a role) and Send back with a comment. The proposal carries the lead's draft plan and is refused while the plan has problems; while it waits the draft cannot change, so the user approves exactly what HQ checked and showed. Approval records `team.approved`, `plan.created` and `task.created`; a plan change with the same team is sent the same way (ADR 0035).

**Scheduler rules**

- A task is ready when all `needs` are done and none of its `files` are locked.
- Ready tasks go to a free agent of the matching role, ordered by milestone, then lead priority, then size.
- One task per agent at a time; shared-file locks are taken on assignment and released on merge or abandon.
- Global limits (machine, account, project priority) apply before any assignment.

**Milestones** (ADR 0040): when every task of a milestone is finished HQ asks the lead for the review (`submit_milestone_review`); the user approves it (approval 4) or sends it back; approval completes the milestone, the next milestone's tasks may then start, and the lead restarts with a summary HQ builds from events.

**Progress** is computed, never self-reported: task progress = merged task size ÷ total size; feature progress = passing acceptance tests ÷ total acceptance criteria.

**Control modes.** Copilot asks the user at every plan or team change. Autopilot auto-approves changes inside user-set limits (max agents, daily budget, allowed on-demand roles) and only notifies; anything outside the limits still waits. In every mode the lead can never raise budgets, grant access, read secrets or merge to the default branch. If the user turns on Autopilot merge (passkey), HQ itself merges a PR once its checks and every gate pass, except PRs touching secrets, CI or HQ's settings, reverts and anything while paused; those still wait for the user (ADR 0086, OQ-37).

## 1.10 Roles, skills and knowledge

A role is a YAML file that grants tools, permissions and gate power — not just a prompt — and v1 ships seven of them.

| Role         | Type                                 | Model tier | Writes code              | Can block a PR                 |
| ------------ | ------------------------------------ | ---------- | ------------------------ | ------------------------------ |
| Lead         | Always-on                            | Large      | No                       | No                             |
| PM           | On-demand (intake, milestone review) | Large      | No                       | No                             |
| Frontend Dev | Always-on                            | Medium     | Yes, in its task's files | No                             |
| Backend Dev  | Always-on                            | Medium     | Yes, in its task's files | No                             |
| QA           | Gate                                 | Medium     | Tests only               | Yes                            |
| Security     | Gate                                 | Large      | No                       | Yes, on critical/high findings |
| Reviewer     | Gate                                 | Medium     | No                       | Yes, requests changes          |

**Role file schema**

```yaml
id: security-engineer
label: Security Engineer
type: gate # always-on | gate | on-demand
mission: Find security issues in every PR; block on critical or high.
model_tier: large
inputs: [pr_diff, handoff, spec, knowledge/architecture.md]
outputs: [gate_report]
permissions:
  read: ["**"]
  write: []
tools:
  - semgrep --config auto
  - gitleaks detect
  - npm audit --audit-level=high
skills:
  - { source: <owner>/<repo>, skill: <name>, ref: <commit-sha> }
checklist:
  - Authn/authz on every new endpoint
  - Input validation (SQL injection, XSS)
  - No secrets in code
  - Vulnerable new dependencies
watchdog: { idle_minutes: 20 }
gate: { can_block: true, block_on: [critical, high] }
escalation: { max_rounds: 2, then: lead }
```

**Skill layers.** Each agent gets at most about 12 skills, assembled from four layers:

1. Base: HQ protocol, git workflow, when to ask the user.
2. Role pack: from the role file.
3. Stack pack: detected from `package.json`, lockfiles, `composer.json`, `requirements.txt`, `go.mod`; any stack works, the registry only adds machine facts.
4. User custom: GitHub URL, uploaded folder, or written in the UI; scoped to project, role or agent.

A skill's scope (`roles`, `agents`, `stacks` in its lock entry or project-skill frontmatter) decides who gets it; one skill per name, the first layer wins, and over about 12 the stack, then custom skills are left out — base and role skills never (ADR 0028).

**Skill safety.** Every third-party skill is pinned to a commit and hashed in `skills-lock.json` (SHA-256 over the skill's `sha256sum`-style file list; re-checked before every delivery, a mismatch is never delivered — ADR 0028). Official = listed by a shipped stack registry entry; Verified = on HQ's verified list (OQ-20); otherwise Community. Trust tiers are shown on install: Official, Verified, Community. Scripts inside a skill are listed before install, and updates show a diff.

**Stack registry.** Small YAML entries per tool holding only what the model cannot know: domains to allow, env var names, MCP URL, official skills, breaking-change notes. Unknown stack → the lead proposes an entry, the user confirms, it is saved. Exact versions from the lockfile go into every agent's context, and docs domains are allowed so agents read current docs.

**Knowledge.** Each repo gets a `knowledge/` folder (`architecture.md`, `conventions.md`, `decisions/`, `lessons.md`). A short summary goes into every role file; agents open the full files when needed. Milestone retros append to `lessons.md` (v1.x).

### 1.10.1 Where skills live and how agents get them

KDSah-HQ's own way of working ships inside the npm package; vendor skills are downloaded and pinned; project skills live in the user's repo.

| Source                    | Stored at                                                          | Versioned by                                             | Example                        |
| ------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------ |
| Core skills (first-party) | `packages/skills/` inside the npm package                          | HQ release                                               | `hq-protocol`, `lead-planning` |
| Third-party skills        | `~/.kdsah-hq/skills-cache/<source>@<sha>/`, shared by all projects | Commit SHA + hash in `<repo>/.kdsah-hq/skills-lock.json` | Vendor framework skills        |
| Project skills            | `<repo>/.kdsah-hq/skills/<name>/SKILL.md`, committed               | The user's git history                                   | "Our API conventions"          |

**Delivery.** When an agent is hired or restarted, HQ copies the resolved skills into its workspace (`.claude/skills/` for Claude Code, `.agents/skills/` for Codex) and lists those paths in `.git/info/exclude`, so they are never committed. Copies, not symlinks, so they work inside sandboxes.

**Precedence.** `hq-protocol` cannot be overridden; project skills may add addenda to other core skills (e.g. extra planning rules) but not remove them. Third-party skills update only on an explicit "Update" with a diff.

**Core skills per role (v1)**

| Role                   | Core skills                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------- |
| All                    | `hq-protocol` (tools, statuses, messages, asking the user), `git-workflow`          |
| Lead                   | `lead-prd-analysis`, `lead-planning`, `lead-team-proposal`, `lead-milestone-review` |
| PM                     | `pm-clarifying-questions`, `pm-spec-writing`                                        |
| Frontend / Backend Dev | `dev-task-workflow`, `handoff-writing`                                              |
| QA                     | `qa-gate`                                                                           |
| Security               | `security-gate`                                                                     |
| Reviewer               | `review-gate`                                                                       |

**Why the lead plans the way we want.** Four things work together, not the prompt alone: (1) core lead skills with templates and rules (walking skeleton first, contracts before parallel work, one PR per task, files and acceptance criteria on every task, shared files flagged); (2) MCP tool schemas that refuse unstructured plans (`create_task` requires files, size, acceptance and role); (3) HQ validation that rejects a bad plan with reasons (cycles, oversized tasks, overlapping files, unknown roles) so the lead fixes it; (4) the benchmark suite, which scores plans on sample PRDs before every release and is how these skills improve.

## 1.11 Git providers and repo workflow

The repo is connected first, before any agent exists, and code reaches the default branch only through a PR (GitHub) or MR (GitLab) that the user merges.

**Repo entry points**

- Run inside an existing local repo: HQ reads `origin`.
- Paste a URL: HQ clones it to `~/.kdsah-hq/projects/<id>/main`.
- New project: HQ creates the repo with the user's permission, through the GitHub or GitLab API with the user's token (ADR 0064; `gh`/`glab` stay optional, ADR 0020/0021), and pushes a first commit.

**Provider interface**

```ts
interface GitProvider {
  kind: "github" | "gitlab"; // + "local" (bare repo) in tests only (ADR 0001)
  checkAccess(): Promise<{
    canPush: boolean;
    canOpenPR: boolean;
    defaultBranch: string;
    protected: boolean;
  }>;
  protectDefaultBranch(): Promise<void>;
  createPullRequest(i: {
    branch: string;
    title: string;
    body: string;
  }): Promise<PR>;
  listPullRequests(since?: string): Promise<PR[]>;
  getReviews(n: number): Promise<Review[]>;
  getChecks(n: number): Promise<CheckStatus>;
  merge(n: number, expectedHead?: string): Promise<void>; // refused if the head moved (ADR 0020)
  forUserAction?(): GitProvider; // same provider, calls count against the user's rate reserve // user action or explicit setting only
  revert(n: number): Promise<PR>;
  diff(n: number, head: string): Promise<PrDiff>; // the PR at exactly `head`, from the merge base (ADR 0051)
}
```

GitHub uses REST + GraphQL over HQ's own client (ETag polling, a rate budget per token with a reserve for the user's actions, merge commits naming the checked head; ADR 0020); GitLab uses REST over the same kind of client with a configurable base URL for self-hosted instances, also under a path prefix (MR `iid` as the PR number, head pipeline as the check, approvals as reviews; ADR 0021); `glab` stays optional for the user. The UI says "PR" or "MR" per provider. Locally HQ polls with conditional requests and a shared rate budget; webhooks arrive with VPS mode.

**Credentials (least privilege)**

| Option                                                                         | Scope                        | Default                   |
| ------------------------------------------------------------------------------ | ---------------------------- | ------------------------- |
| Fine-grained token for this repo only (GitHub) / project access token (GitLab) | Contents + PR/MR on one repo | Yes, guided in the wizard |
| User's full CLI token (`gh auth token`, `glab`)                                | All the user's repos         | Advanced shortcut         |
| GitHub App                                                                     | Per-install                  | Later                     |

In sbx mode the token sits in Docker's secret store and the proxy injects it, so agents can push without ever holding it. In Lite mode a credential helper served by HQ provides it per request.

**Branch and commit rules**

- Branch per task: `<agent>/<task-id>-<slug>` (e.g. `meera/M2-T07-cart-page`).
- PR/MR title `[M2-T07] Cart page`; HQ links PR to task by that id.
- Commit author `Meera (KDSah-HQ)`, with trailer `HQ-Task: M2-T07`.
- Default branch protected three ways: provider branch protection (wizard offers one click), a pre-push hook in every agent clone that rejects the default branch and `--force`, and the `PreToolUse` check.
- After a merge, HQ tells other agents to merge the default branch into theirs (never rebase pushed work: pre-push refuses rewritten commits, ADR 0014); conflicts become a task for the branch owner.

**PRD in the repo.** The PRD is converted to Markdown and committed to `docs/prd/prd.md`, with the lead's spec at `docs/prd/spec.md`, through a PR the user approves. Every clone then has the same PRD with history.

**Existing vs empty repo.** Existing code: the lead (or architect step) analyses stack and structure and writes `knowledge/architecture.md` before proposing a team. Empty repo: the first task is always a walking skeleton (scaffold, one page, DB connection, CI), merged before parallel work starts.

## 1.12 Reliability and coordination safeguards

The system assumes laptops sleep, sessions die and agents collide, and every one of those has a coded response.

| Failure                                   | Safeguard                                                                                                                                      |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Daemon crash or restart                   | State rebuilt from `events`; each task resumes from its last checkpoint (branch pushed, PR opened, gate state)                                 |
| Machine sleep                             | Wake detected by a clock gap; sessions checked; dead ones restarted with a resume prompt built from events                                     |
| Agent session dies mid-task               | Watchdog restarts it with the task, handoff notes and last diff summary                                                                        |
| Rate limit or provider outage             | Agent moves to `paused`; UI shows the reset time; auto-resume on reset; no task is failed for it                                               |
| Agent stuck or looping                    | Watchdog: no progress events for a configurable window → nudge, then stop and escalate to lead, then to the user                               |
| Something going wrong fast                | Emergency stop: one button and hotkey stop every agent in the project (or all projects) at once                                                |
| Bad change already merged                 | Revert task: one click opens a revert PR/MR (merged through an ordinary merge item) and puts the task back to todo, held until the revert is merged (ADR 0042) |
| Two agents touching the same shared files | Locks on `package.json`, lockfiles, migrations, route indexes and any path the lead marks shared; the scheduler never runs two holders at once |
| Migration order clashes                   | Timestamp-named migrations enforced by the Backend role and checked by the Reviewer gate                                                       |
| Dev ↔ gate ping-pong                      | Max rounds per gate (default 3) → lead → user                                                                                                  |
| Lead context bloat                        | Lead restarts each milestone with a summary generated from events (plan, decisions, open issues)                                               |

Rate limits and revert (ADR 0033): a `Notification` or `Stop` hook (and, on `Stop`, the turn's terminal output) goes through the adapter's `isRateLimited`; the agent and its project's other agents on the same account pause (`ratelimit.paused`, `paused` with `resetAt`; 15 minutes when the CLI gives no time) and resume on the 60 s pass once the reset has passed (nudge, or a start with the resume prompt). A revert asks the provider for a revert PR, records `task.reverted` and moves the task to `todo`; how the revert PR is merged first is OQ-23.

**Handoff packet.** Written by `write_handoff` when a task moves to a gate, attached to the PR/MR:

```yaml
task: M2-T07
summary: Cart page with quantity edit and remove
how_to_test: ["pnpm test cart", "open /cart, add 2 items, change qty"]
risky: ["price rounding in cartTotal()"]
left_out: ["coupon codes — task M2-T11"]
files: [src/app/cart/page.tsx, src/lib/cart.ts]
```

**Structured messages.** Every message has a kind and a thread. Gates and the lead filter by kind, and the office shows a different bubble per kind.

**Verification before gates.** Before any gate runs, HQ itself runs the project's lint, typecheck, tests and build (commands detected or set in config). A red result goes straight back to the author without spending gate tokens.

## 1.13 Security and threat model

The main threat is an agent being steered by text it reads (PRD, repo files, web pages, issue comments, skills), so no agent ever holds the power to do lasting damage on its own.

| Threat                                      | Mitigation                                                                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Prompt injection via PRD, repo, docs or web | Agents cannot merge, grant access, read secrets, create agents or change budgets; risky actions go through the user's Inbox |
| Agent impersonating the lead                | Per-agent tokens; identity from token, never from a header                                                                  |
| Agent approving its own work (Lite mode)    | Every approval needs the user's passkey with user verification, bound to the decision, payload and PR head; agents start only after a passkey exists; a passkey list changed outside HQ freezes approvals. Code running as the user can still patch HQ itself, so Lite is for trusted work and sbx is the hard boundary (ADR 0011). The user may let one confirmation last 15 min, 1 h or 8 h, or never ask; changing that always needs the passkey and the audit records how each decision passed (ADR 0082, OQ-36) |
| Writing outside the task                    | `PreToolUse` file-scope check against task `files` and locks                                                                |
| Pushing to the default branch               | Provider protection + pre-push hook + hook check                                                                            |
| Token theft from the workspace              | sbx: git and AI tokens never enter the VM (only the agent's own HQ token, carrying only its powers; ADR 0019). Lite: credential helper, no token in env or files; issuance audited and limited, but code running as the user can still ask the helper (fine-grained single-repo token; ADR 0018) |
| Over-broad git token                        | Fine-grained, single-repo token by default                                                                                  |
| Malicious or changed skill                  | Commit-pinned, hashed, trust tier shown, scripts listed, update diff                                                        |
| Data exfiltration over network              | sbx deny-by-default with per-agent allowlist; Lite mode shows a persistent warning                                          |
| Secrets committed by an agent               | Gitleaks in the Security gate plus a pre-commit scan in every clone                                                         |
| Local UI hijack                             | Daemon binds to 127.0.0.1, browser token per start, origin check on WebSocket                                               |
| Telegram approval spoofing                  | Bot paired to one chat id with a one-time code; Telegram only notifies and links to the browser, where the passkey approves (ADR 0011) |

An audit view in the Timeline lists every permission grant, secret access request, merge and emergency stop. `SECURITY.md` documents the model and how to report vulnerabilities.

## 1.14 Cost tracking and budgets

Token usage is measured the same way for subscription and API agents; only the meaning of the number differs.

- **Source.** On each `Stop` hook HQ reads new lines from the CLI's transcript (`transcript_path`), takes per-response usage (input, output, cache read, cache write) and writes `usage.recorded` events. Claude Code's OpenTelemetry export is an alternative source, verified against current docs before use.
- **Price table.** `prices.json` with per-model rates, versioned and updatable without a release. Never hardcoded.
- **API mode.** Tokens × price = cost per agent, task, milestone and day. Hard caps: daily and per-project budget; at 80% a warning, at 100% agents pause.
- **Subscription mode.** Shows tokens and an "API-equivalent" value. Protection comes from the max-parallel-agents setting (default 2–3) and rate-limit pause/resume.
- **Estimates.** The team proposal carries a rough token estimate per milestone so the user approves cost along with the team.
- **Details (ADR 0032).** The shipped table is `packages/skills/prices.json`; `~/.kdsah-hq/prices.json` replaces it when valid. A model is priced by its id (or that id with date, context or version suffixes); without a row its tokens are recorded and its cost is unknown. HQ reads only the agent's own session transcript (a `.jsonl` named after the session inside the CLI's own folder, not claimed by another agent), resumes from each path's stored offset, and sums a stop's usage per model. Agents on an API-key account are in API mode; the rest are subscription mode. At 100 % the project is paused (reason `budget`) and its agents stopped like an emergency stop, decided from the spend on every check; a spent budget refuses resume until the limit is raised; HQ never resumes a budget pause by itself.
- **Where it shows.** HUD cost pill, wall cost meter in the office, Cost screen (per agent / task / day), budget warnings in the Inbox and Telegram.

## 1.15 UI/UX and design system

The living office is the main screen, with a game-style HUD on top and a clean dashboard one keypress away; both are views of the same event stream.

**Direction: cozy tycoon sim + RTS command HUD.** Warm, playful office where small agents visibly work; sharp, information-dense HUD with hotkeys.

**Avoid (AI slop):** purple-blue gradients, glow and glassmorphism everywhere, sparkle icons, emoji in buttons, identical rounded cards with no hierarchy, default shadcn look, vague "Powered by AI" copy.

**Visual identity**

- Palette: deep ink navy base, marigold/saffron accent, mint for success, coral for danger, warm off-white text. One accent at a time; status never shown by colour alone (shape + label too).
- Type: a pixel display face for headings (not Pixelify Sans, which jsm-hq uses), a clean sans for UI (Geist or Satoshi), monospace for numbers and terminals (JetBrains Mono).
- Office: top-down pixel art in v1, original style, drawn procedurally or from licensed sprite sheets; isometric later. Rooms: war room (whiteboard with PRD and milestones), dev floor, chai lounge, user's desk with inbox, QA lab, Security room, Review desk, PR conveyor belt to `main`.
- Light and dark themes from tokens; reduced-motion mode; Hindi and English UI strings from day one.

**Office: event → animation**

| Event             | In the office                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| PRD ingested      | Lead, PM meet at the war-room whiteboard                                                         |
| Team approved     | New agents walk in the door and take desks                                                       |
| Task assigned     | Lead walks to the dev's desk with a bubble                                                       |
| Agent working     | Typing at desk; monitor shows its task progress                                                  |
| PR opened         | Parcel rolls onto the belt through QA → Security → Review gates; lights amber, then green or red |
| Gate failed       | Parcel flies back to the author's desk                                                           |
| Needs the user    | Red "!" over the agent; red dot on the user's inbox desk                                         |
| Watchdog: stuck   | Agent paces or scratches head                                                                    |
| Budget near limit | Wall cost meter turns red                                                                        |
| Milestone done    | Whiteboard tick and a short celebration                                                          |
| Rate-limit pause  | Agents in the chai lounge with a clock showing the reset                                         |

**HUD and screens.** Top HUD: milestone progress, agents working, cost today, "Needs you" counter. Click an agent → drawer with live terminal, task, messages, cost. Screens: Lobby (all projects), Office, Home dashboard, PRD, Plan (Kanban + dependency graph), Team, Inbox, PRs and gates, Timeline (with replay and audit), Cost, Settings.

**Hotkeys**

| Key           | Action                    |
| ------------- | ------------------------- |
| `1`–`9`       | Select agent              |
| `N`           | Jump to Needs you         |
| `Tab`         | Office ↔ dashboard        |
| `Space`       | Pause / resume all agents |
| `Shift`+`Esc` | Emergency stop (confirm)  |
| `/`           | Command palette           |

Hotkeys follow WCAG 2.1.4 (ADR 0050): `Space` and `Tab` act only when focus is on the page body or the office canvas (on a control they keep their browser meaning); character keys never fire in inputs or dialogs and can be turned off with a "Keyboard shortcuts" switch (the emergency stop stays); every hotkey has a visible button.

**Juice, with restraint.** Micro-animations 150–250 ms; optional soft sounds for Needs you and merges; achievements (first PR merged, zero-failure milestone, 100 tasks); day/night lighting from local time. Data screens stay plain and readable.

## 1.16 Performance and scalability

Performance targets are checked in CI, and the engine/UI split plus storage and runtime adapters let HQ grow beyond one laptop without a rewrite.

| Target                           | Budget                       |
| -------------------------------- | ---------------------------- |
| First load of HQ UI (local)      | < 1.5 s                      |
| Office frame rate with 20 agents | 60 fps active, ≤ 30 fps idle |
| Browser tab memory               | < 300 MB                     |
| Event → UI update                | < 100 ms                     |
| Daemon idle CPU                  | Near zero between events     |
| Timeline with 10,000 events      | Smooth scroll                |

**Office.** PixiJS (WebGL), sprites in one texture atlas, static layers rendered once and cached, off-screen culling, object pooling, frame rate dropped when idle and rendering stopped in background tabs, A\* pathfinding on a tile grid computed off the render path.

**Data path.** WebSocket sends deltas, batched every ~50 ms, never full snapshots after the first. Long lists virtualised. Terminals mounted only when visible, backed by server-side `@xterm/headless` buffers. The office bundle is lazy-loaded so the dashboard paints first.

**Server.** SQLite WAL, prepared statements, periodic snapshots of projections so recovery replays only recent events. Projections keep only open rows in memory: finished rows of history-heavy projections (delivered messages) are written to their table and leave memory and snapshots (ADR 0008).

**Scalability seams.** Engine and UI talk only through the HTTP/WS API, so the web UI, Telegram bot, CLI and a future desktop app are all clients. Storage adapter (SQLite → Postgres/MySQL) and runtime adapter (local sandbox → remote runner) are interfaces from v1, enabling VPS mode and agents on other machines later.

## 1.17 Setup, onboarding and CLI

The wizard detects the OS, shows only that OS's commands, verifies each step with a green tick, and explains every tool in one plain sentence.

**Wizard steps**

1. Machine check: OS, RAM, CPU → suggested max agents.
2. Prerequisites: Node 22+, git 2.31+, tmux 3.2+ (macOS/Linux), a working OS keychain, optional Docker sbx; `gh` or `glab` optional (HQ uses the GitHub and GitLab APIs itself, ADR 0020/0021).
3. Sandbox mode: sbx or Lite (with plain-language trade-off).
4. Connect repo (local, URL, or new) and git credentials; offer default-branch protection.
5. Connect AI accounts (Claude subscription / API key, ChatGPT / OpenAI key).
6. Create your passkey: your fingerprint, face or device PIN approves every merge (agents start only after one exists, ADR 0011; OQ-29). Settings can let one confirmation last a while, or never ask (ADR 0082).
7. Confirm the network domains of the detected stack (they are added only once confirmed, with the passkey; OQ-20, ADR 0064).
8. Optional Telegram pairing.
9. Optional test run: the lead adds one line (which the user can edit) to the README through a PR, proving the whole loop — the one task the lead may write, README only (OQ-32). It comes before the PRD so the lead is free.
10. Upload or paste the PRD.

**macOS**

```bash
brew install node git gh glab tmux
gh auth login            # or: glab auth login
curl -fsSL https://claude.ai/install.sh | bash
```

**Windows (PowerShell, experimental)**

```powershell
winget install OpenJS.NodeJS.LTS
winget install --id Git.Git -e
winget install --id GitHub.cli
irm https://claude.ai/install.ps1 | iex
```

**Ubuntu / Linux**

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs git gh tmux
curl -fsSL https://claude.ai/install.sh | bash
```

**Optional: Docker Sandboxes**

```bash
# macOS
brew trust docker/tap && brew install docker/tap/sbx
# Windows
winget install -h Docker.sbx
# Ubuntu
curl -fsSL https://get.docker.com | sudo SBX=1 sh

sbx login
sbx policy init deny-all   # HQ allows each agent's own list per sandbox (ADR 0019)
```

Install commands are re-verified against official docs before each release; the wizard links to them.

**CLI**

```bash
npx kdsah-hq                  # open (or register) the project in this folder
npx kdsah-hq list             # all projects and status
npx kdsah-hq pause <project>  # stop a project's agents, free RAM
npx kdsah-hq resume <project>
npx kdsah-hq stop             # stop the daemon
npx kdsah-hq emergency-stop [project]  # stop every agent now and pause (ADR 0031)
npx kdsah-hq doctor           # re-run setup checks
npx kdsah-hq passkeys add     # open the passkey page in the browser (agents start only after one, ADR 0011/0024)
npx kdsah-hq passkeys reset   # forget every passkey (stops every agent first)
npx kdsah-hq --port 8420      # custom port
```

## 1.18 Notifications: Telegram

Telegram lets the user follow HQ from a phone without exposing the local daemon to the internet. It notifies only: approvals happen in the browser with the user's passkey (ADR 0011).

- The user creates their own bot with BotFather and pastes the bot token in Settings (stored in the keychain).
- Pairing: HQ shows a one-time code; the user sends it to the bot; only that chat id is accepted afterwards.
- The daemon uses long polling, so no public URL or port forwarding is needed. Notifications stop while the daemon is off.
- Sent: Needs you items, milestone done, gate failures after max rounds, budget warnings, rate-limit pauses, watchdog escalations.
- Each Needs you message carries a link that opens the item in the local UI, where the passkey confirms it.
- Inline buttons: pause or resume a project; emergency stop. No approval of any kind is accepted from Telegram.
- Per-event toggles and quiet hours in Settings.

## 1.19 Open source, licensing and release

KDSah-HQ ships as a free npm package under Apache-2.0 with a separate trademark policy, and every release is tested on all three OSes before publishing.

**License and brand**

- Apache-2.0 for code; `TRADEMARKS.md` reserves the name and logo. Final choice confirmed with an IP/legal expert before launch.
- Any code adapted from jsm-hq keeps its MIT copyright notice in `THIRD_PARTY_NOTICES.md`.
- Name checks before launch: npm, GitHub organisation, domain, trademark search.
- README states plainly: the tool is free; AI usage is billed to the user's own Claude or OpenAI account.

**Privacy.** `PRIVACY.md`: everything runs locally; only model providers and the git host receive data; no telemetry by default. Any usage telemetry is opt-in, anonymous and documented field by field.

**Release process**

- Changesets for semantic versioning and changelog.
- CI matrix: every PR runs Ubuntu, Windows and a bare Linux job with no compilers (proving native modules — `node-pty`, SQLite driver — install from prebuilt binaries); macOS runs on demand at every phase gate and before every release (ADR 0013).
- Benchmark suite (sample PRDs) run before each minor release; results published.
- npm publish with provenance from CI only.
- Config and DB schema versioned; migrations tested on upgrade from the previous two minors.

**Community files.** `README.md` with a 2-minute demo GIF, `docs/getting-started.md`, sample PRD, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue and PR templates, public roadmap, role and skill contribution guide.

## 1.20 Monorepo structure and tech stack

A pnpm workspace keeps the engine, adapters and UI as separate packages so each can be tested alone and swapped later.

```text
kdsah-hq/
├── packages/
│   ├── core/              # engine: event store, projections, scheduler, planner, gates, locks, watchdog, cost
│   ├── daemon/            # HTTP + WebSocket API, Team MCP server, hook receiver, global scheduler
│   ├── adapters-agent/    # claude-code, codex (+ fake-agent for tests)
│   ├── adapters-sandbox/  # sbx, lite
│   ├── adapters-git/      # github, gitlab
│   ├── notify-telegram/
│   ├── skills/            # core first-party skills shipped in the npm package
│   ├── ui/                # Vite + React dashboard, HUD, drawers
│   ├── office/            # PixiJS office, lazy-loaded
│   ├── cli/               # `kdsah-hq` bin (a client of the daemon; the wizard backend is in daemon/src/setup, ADR 0064)
│   └── shared/            # types, zod schemas, event definitions
├── roles/                 # v1 role YAML files
├── registry/              # stack registry YAML
├── benchmarks/            # sample PRDs + scoring
└── docs/
```

| Layer      | Choice                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| Runtime    | Node 22+, TypeScript (strict)                                                                            |
| API        | Fastify or Hono for HTTP, `ws` for WebSocket, MCP TypeScript SDK (Streamable HTTP)                       |
| Storage    | SQLite via better-sqlite3 (or built-in `node:sqlite` once stable), Drizzle ORM                           |
| Validation | zod for every tool input, event payload and config file                                                  |
| Terminals  | tmux (macOS/Linux), `@lydell/node-pty` prebuilt (Windows), `@xterm/headless` + xterm.js                  |
| UI         | Vite, React, TypeScript, Tailwind, shadcn/ui (restyled), Zustand, TanStack Virtual, React Flow, Recharts |
| Office     | PixiJS v8, texture atlases, A\* pathfinding                                                              |
| Testing    | Vitest, Playwright, fake-agent scenarios, benchmark runner                                               |
| Release    | pnpm, Changesets, GitHub Actions, npm provenance                                                         |

## 1.21 v1 roadmap

v1 is built in five phases, and a phase is done only when its gate demo works end to end; dates are set once contributors are known.

```mermaid
flowchart LR
  P0[Phase 0<br/>Foundations<br/>daemon, events, CLI, fake agent] --> G1{{Gate: fake agent task<br/>to merged PR}}
  G1 --> P1[Phase 1<br/>Agents + Git<br/>adapters, sandboxes, tokens, GitHub + GitLab]
  P1 --> G2{{Gate: real PRs on<br/>both providers, safely}}
  G2 --> P2[Phase 2<br/>Orchestration<br/>PRD, plan, team, scheduler, gates, recovery, cost]
  P2 --> G3{{Gate: sample PRD built<br/>with 4 approvals}}
  G3 --> P3[Phase 3<br/>Experience<br/>dashboard, office, HUD, wizard, Telegram]
  P3 --> G4{{Gate: office + HUD at<br/>performance budget}}
  G4 --> P4[Phase 4<br/>Launch<br/>benchmarks, docs, security review, npm]
  P4 --> G5{{v1.0 on npm}}
```

**Phase 0 — Foundations**

- [ ] pnpm monorepo, TypeScript strict, Vitest, CI matrix (macOS, Ubuntu, Windows, bare Linux)
- [ ] `shared`: zod schemas for events, config and role files
- [ ] `core`: event store (SQLite WAL), projections, snapshot + replay
- [ ] `daemon`: lifecycle, `daemon.json`, project registry, HTTP/WS API, browser token
- [ ] `cli`: `npx kdsah-hq`, list/pause/resume/stop/doctor, OS setup checks
- [ ] Fake-agent adapter that emits hooks, MCP calls and PRs from a script

Gate: a fake agent takes a scripted task to a merged PR on a local git remote, and a daemon restart mid-task resumes correctly.

**Phase 1 — Agents and Git**

- [ ] Team MCP server with per-agent tokens and role checks
- [ ] Hook receiver + `PreToolUse` enforcement (file scope, locks, lead no-write, no default-branch push)
- [ ] Claude Code and Codex adapters (config writer, usage parser, auth and rate-limit detection)
- [ ] Sandbox adapters: sbx (proxy secrets, network policy) and Lite (credential helper, proxy, denylist)
- [ ] Session host: tmux / node-pty, headless terminal buffers
- [ ] GitProvider: GitHub and GitLab (incl. self-hosted), branch protection, pre-push hook
- [ ] Accounts: keychain storage, guided sign-in queue
- [ ] Network allowlist layers, `request_access` for domains, `network.yaml`

Gate: real Claude Code and Codex agents each open a PR/MR on GitHub and GitLab in both sandbox modes; impersonation and out-of-scope writes are blocked in tests.

**Phase 2 — Orchestration**

- [ ] PRD ingest (PDF, Markdown, paste → `docs/prd/`), spec + clarifying questions
- [ ] Planner tools, `propose_team` + validation, hiring pipeline
- [ ] Scheduler, locks, priorities, global limits
- [ ] HQ checks runner, gate roles and reports, round limits, escalation
- [ ] Handoff packets, structured messages, wake nudge
- [ ] Recovery: crash and sleep, rate-limit pause, watchdog, emergency stop, revert
- [ ] Seven role files, core skills (`packages/skills`), skill layers + lock file, stack registry, `knowledge/` folder
- [ ] Cost: usage parsing, price table, budgets

Gate: a sample e-commerce PRD goes from upload to two merged milestones with exactly the four approval points, in both Copilot and Autopilot (Autopilot merge off; with it on, ordinary merges need no approval, ADR 0086).

**Phase 3 — Experience**

- [ ] Design system: tokens, palette, type, light/dark, Hindi and English strings
- [ ] Screens: Lobby, Home, PRD, Plan, Team, Inbox, PRs and gates, Timeline, Cost, Settings (incl. Network)
- [ ] Office: layout generator, sprites, pathfinding, event → animation map, HUD, drawers, hotkeys
- [ ] Setup wizard UI per OS
- [ ] Telegram bot with pairing, notifications with links, pause/resume and emergency stop

Gate: performance budgets met with 20 simulated agents, and first-time users finish setup on each OS without help in usability tests.

**Phase 4 — Launch**

- [ ] Benchmark suite of sample PRDs, results published
- [ ] Security review against the threat model; `SECURITY.md`, `PRIVACY.md`
- [ ] Docs, demo GIF, `CONTRIBUTING.md`, templates, public roadmap
- [ ] Name, trademark and license checks closed
- [ ] Changesets + npm provenance release

Gate: v1.0.0 published on npm.

## 1.22 Risks and open questions

The biggest risks are external CLIs changing under us and the v1 scope itself; both are handled by adapters, contract tests and a firm scope line.

| Risk                                                       | Impact                          | Mitigation                                                             |
| ---------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------- |
| Claude Code / Codex change hooks, flags or output          | Agent state or usage breaks     | Adapter layer, contract tests per CLI version, pinned minimum versions |
| Scope (GitHub + GitLab + two sandbox modes + office in v1) | Late launch                     | Phase exit criteria; office art can ship simple and improve in v1.x    |
| Subscription limits with parallel agents                   | Stalls, poor first impression   | Default parallel cap, clear limit messaging, API-key option            |
| Integration bugs between parallel tasks                    | Product doesn't work end-to-end | Walking skeleton first, API contracts, milestone E2E tests             |
| Docker sbx availability or terms change                    | Sandbox mode unusable           | Lite mode as fallback; runtime adapter for plain Docker later          |
| Cost surprises                                             | Users abandon                   | Estimates in team proposal, budgets, Cost screen                       |
| Prompt injection                                           | Damage to repo or accounts      | Threat model (1.13); no high-power tools for agents                    |

**Open questions**

- [ ] `kdsah-hq` free on npm, GitHub org and domain; trademark search clear?
- [ ] Apache-2.0 confirmed by an IP/legal expert?
- [ ] Anthropic and OpenAI terms re-checked for running user-logged-in CLIs in automated multi-agent setups?
- [ ] Office art: procedural or licensed sprite sheets, and who draws it?
- [ ] Contributors and timeline for v1?

---

# Part 2 — LLD

Module-level contracts that turn the HLD into code; where Part 2 and Part 1 disagree, Part 1 wins and Part 2 is fixed.

## 2.1 State machines

Task and agent states change only through events, and every transition below is enforced in the `tasks` and `agents` projections.

```mermaid
stateDiagram-v2
  [*] --> Todo
  Todo --> Assigned: scheduler (needs done, locks free)
  Assigned --> InProgress: agent starts
  InProgress --> Checks: PR opened / new push
  Checks --> InProgress: fail
  Checks --> Gates: pass
  Gates --> InProgress: changes requested
  Gates --> ReadyToMerge: all gates pass
  ReadyToMerge --> Done: user merges
  ReadyToMerge --> InProgress: user denies merge (ADR 0003)
  Done --> Reverted: user reverts
  Reverted --> Todo: back to todo
  Done --> [*]
```

Any active task state can also move to **Blocked** (waiting on the user or another task) and back, or to **Cancelled** by the lead or user. If its agent is lost, an Assigned or In progress task returns to Todo with its branch kept.

| Agent state    | Meaning                                                   | In the office                  |
| -------------- | --------------------------------------------------------- | ------------------------------ |
| `provisioning` | Sandbox, clone and workspace files being created          | Walking in the door            |
| `signing_in`   | Waiting for CLI login                                     | At desk, "!" with a key icon   |
| `idle`         | Online, no task                                           | Lounge or desk, relaxed        |
| `working`      | Session active on a task                                  | Typing, monitor shows progress |
| `needs_input`  | Permission prompt or `ask_user` open                      | Red "!" above head             |
| `paused`       | Rate limit, budget, user or project pause (reason stored) | Chai lounge, clock shows reset |
| `stuck`        | Watchdog flagged no progress                              | Pacing                         |
| `offline`      | Session gone, recovery pending                            | Desk empty, chair turned       |
| `stopped`      | Removed from the team                                     | Leaves through the door        |

## 2.2 Package interfaces

Packages depend only on these interfaces from `shared`; adapters are injected at daemon start, so tests swap in fakes.

```ts
// shared/events.ts — every event is a discriminated union member validated by zod
export type HqEvent =
  | { type: "task.assigned"; taskId: string; agentId: string }
  | {
      type: "gate.failed";
      prNumber: number;
      gate: GateKind;
      report: GateReport;
    }
  | { type: "usage.recorded"; agentId: string; taskId?: string; usage: Usage };
/* …one member per event type in 1.5 Data model */

export interface EventStore {
  append(e: HqEvent, meta: { actor: Actor; at?: string }): StoredEvent; // sync, one transaction
  appendMany(es: HqEvent[], meta: { actor: Actor }): StoredEvent[];
  since(
    id: number,
    filter?: { types?: HqEvent["type"][]; taskId?: string },
  ): Iterable<StoredEvent>;
  subscribe(fn: (e: StoredEvent) => void): () => void;
}

export interface Projection<S> {
  // tasks, agents, prs, locks, usage…
  name: string;
  apply(state: S, e: StoredEvent): S; // pure
  snapshotEvery: number; // events between snapshots
}

export interface Scheduler {
  tick(now: Date): Assignment[]; // pure over current projections + limits
}

export interface GateRunner {
  runChecks(pr: PullRequest): Promise<CheckResult>; // lint, typecheck, test, build
  dispatch(pr: PullRequest, gates: GateKind[]): void; // wakes gate agents
}

export interface Watchdog {
  scan(now: Date): WatchdogAction[]; // nudge | restart | escalate
}

export interface SandboxAdapter {
  mode: "sbx" | "lite";
  create(agent: Agent, workspace: string): Promise<SandboxHandle>; // handle.wrap?: sbx runs the agent itself (ADR 0019)
  applyNetwork(agent: Agent, allow: string[]): Promise<void>;
  setSecret(
    scope: "global" | { agentId: string },
    name: string,
    valueRef: SecretRef,
  ): Promise<void>;
  stop(agent: Agent): Promise<void>;
  destroy(agent: Agent): Promise<void>;
}

export interface SessionHost {
  // tmux | node-pty (ADR 0012)
  readonly kind: "tmux" | "pty" | "process";
  readonly survivesRestart: boolean; // tmux: true; node-pty: false (agents stop with the daemon)
  start(
    agent: Agent,
    cmd: string[],
    cwd: string,
    env: Record<string, string>,
  ): Promise<void>;
  write(agentId: string, text: string): void; // only the fixed wake nudge
  onOutput(agentId: string, fn: (chunk: string) => void): () => void;
  recentOutput(agentId: string, maxBytes: number): Promise<string>; // seeds a terminal mirror
  isAlive(agentId: string): Promise<boolean>;
  kill(agentId: string): Promise<void>;
}

export interface Notifier {
  // telegram, later slack…
  send(n: Notification): Promise<void>;
  // only pause / resume a project or emergency stop: never an approval (§1.18, ADR 0062)
  onAction(fn: (a: NotificationAction) => void): void;
}

export interface SecretStore {
  // OS keychain or sbx secret store
  put(ref: SecretRef, value: string): Promise<void>;
  has(ref: SecretRef): Promise<boolean>; // values never read back into the UI
  get(ref: SecretRef): Promise<string | undefined>; // HQ internals only (ADR 0010)
  delete(ref: SecretRef): Promise<void>;
}
```

`AgentAdapter` (1.6) and `GitProvider` (1.11) complete the set. Rules: `core` has no I/O except through these interfaces; `daemon` wires them; `ui` and `office` import `shared` and the pure projection code of `core` (one implementation of every state machine, ADR 0048).

## 2.3 HTTP and WebSocket API

The daemon binds to 127.0.0.1 only; browser calls carry the per-start browser token, agent calls carry the agent's own token, and every write becomes an event.

| Method | Path                                     | Caller            | Purpose                                               |
| ------ | ---------------------------------------- | ----------------- | ----------------------------------------------------- |
| GET    | `/`, `/p/*`, `/setup`, `/passkeys`, `/assets/*` | Browser    | The web UI (no token; host check; strict CSP; the token arrives in the URL fragment, ADR 0024, ADR 0046) |
| GET    | `/passkey`                               | Browser           | Redirects to `/passkeys` (the CLI's old link; ADR 0051) |
| GET    | `/api/projects`                          | UI, CLI           | List projects with status and their Lobby line (ADR 0045) |
| POST   | `/api/projects`                          | CLI               | Register a folder or repo URL                         |
| POST   | `/api/projects/:id/pause` / `resume`     | UI, CLI, Telegram | Stop or start a project's agents                      |
| POST   | `/api/projects/:id/prd`                  | UI                | Upload PDF/Markdown or pasted text (ADR 0039: up to 10 documents; refused while a spec waits or once it is approved) |
| GET    | `/api/projects/:id/spec`                 | UI                | The inputs, the current spec in full and its questions (ADR 0039); once approved, the answers file (ADR 0052) |
| GET    | `/api/projects/:id/milestones/:milestoneId/review` | UI      | A milestone review in full (ADR 0040)                 |
| GET    | `/api/projects/:id/snapshot`             | UI                | Full projections once, on connect; `sessions` says whether agents survive a daemon restart (ADR 0012) |
| GET    | `/api/projects/:id/events`               | UI                | Older events, newest first, paged (`before`, `limit`), token hashes removed (ADR 0045) |
| GET    | `/api/projects/:id/messages`             | UI                | Message history by agent or thread, paged (ADR 0008, ADR 0045) |
| GET    | `/api/limits`                            | UI                | Agents running on this machine and per AI account (ADR 0045) |
| POST   | `/api/projects/:id/actions/:actionId`    | UI                | Resolve an Inbox item (approve, edit, deny + payload); needs a passkey approval (ADR 0011); budget and sign-in items are marked done with `approve` (ADR 0051) |
| GET/POST | `/api/projects/:id/lead-chat`          | UI                | The owner's chat with the lead: list (with read times, replying) and send; never an approval (ADR 0089) |
| GET    | `/api/projects/:id/prs/:number/diff`     | UI                | The PR's diff at the head a merge approval binds to, with size limits (ADR 0051) |
| POST   | `/api/approvals/options`                 | UI                | A passkey challenge bound to one decision, its payload and the PR head (ADR 0011); refused if the PR moved past the `head` the user saw (ADR 0051); `{ skip: true }` when the user's passkey window covers it (ADR 0082) |
| GET/PUT | `/api/approvals/policy`                 | UI                | How long a passkey approval lasts and whether a window is open; a change always needs the passkey (ADR 0082) |
| GET/POST | `/api/passkeys`, `/api/passkeys/options` | UI              | List / register passkeys (ADR 0011)                   |
| POST   | `/api/passkeys/reset`                    | CLI (local token) | Stop every agent, then remove every passkey (ADR 0011) |
| POST   | `/api/projects/:id/agents/:agentId/stop` | UI                | Stop one agent: it leaves the team, its task returns to todo with the branch kept, no replacement until the next approved team; not the lead (ADR 0044) |
| POST   | `/api/projects/:id/emergency-stop`       | UI, Telegram, CLI | Stop all agents in the project (and pause it, ADR 0031) |
| POST   | `/api/emergency-stop`                    | UI, Telegram, CLI | Stop all agents in every project (ADR 0031)           |
| POST   | `/api/projects/:id/tasks/:taskId/revert` | UI                | Open a revert PR/MR                                   |
| GET    | `/api/projects/:id/tasks/:taskId/handoff` | UI               | The task's latest handoff, for the agent drawer (ADR 0053) |
| GET/PUT | `/api/projects/:id/settings`            | UI                | Mode, limits, budgets, network preset and project list; seeded from the committed files, then kept in the event log; widening changes need a passkey (ADR 0043) |
| GET    | `/api/projects/:id/network`              | UI                | Every agent's allowlist now, with layers and exfil warnings; network.yaml error (ADR 0057) |
| POST   | `/api/projects/:id/access-requests`      | UI                | Ask for a domain on an agent's behalf: an Inbox item like `request_access` (ADR 0057) |
| GET/PUT | `/api/settings`                         | UI                | This machine's settings: sandbox mode (OQ-24, no passkey) and notification choices (ADR 0056) |
| GET    | `/api/telegram`                          | UI                | Telegram status: bot connected, chat paired, pairing open (ADR 0063; never the token) |
| POST/DELETE | `/api/telegram/pairing`             | UI                | Open pairing (one-time code) / unpair (ADR 0063)      |
| POST   | `/api/accounts`                          | UI                | Connect an account (secret goes to SecretStore; body in ADR 0007) |
| GET    | `/api/accounts`                          | UI                | List accounts (never secrets; ADR 0010)               |
| GET    | `/api/projects/:id/signin-queue`         | UI                | Agents still to sign in to their CLI (ADR 0010)       |
| GET    | `/api/setup/checks`                      | UI, CLI           | OS prerequisite checks with fix commands              |
| GET    | `/api/setup/state`                       | UI                | What setup has done (each wizard step's tick, first run; ADR 0064) |
| POST   | `/api/projects/:id/setup/test-run`       | UI                | Start the setup test run: the lead adds one line to README.md (OQ-32, ADR 0067) |
| POST   | `/api/projects/:id/setup/test-run/cancel` | UI               | Cancel a started test run (OQ-33; no passkey)          |
| POST   | `/api/setup/finish`                      | UI                | The wizard is finished on this machine                |
| POST   | `/api/setup/clone` / `new`               | UI                | Connect a repository by cloning its address, or create a new one (ADR 0064) |
| POST   | `/api/setup/projects/:id/access` / `protect` | UI            | The token's access; protect the default branch in one click (§1.11) |
| GET    | `/api/projects/:id/stack`                | UI                | Detected stacks and their domains: pending, allowed or denied (OQ-20, ADR 0065) |
| POST   | `/api/projects/:id/stack/domains`        | UI                | Decide detected domains; allowing needs the passkey (ADR 0065) |
| POST   | `/api/daemon/shutdown`                   | CLI (local token) | Graceful daemon stop for `kdsah-hq stop` (ADR 0004)   |
| POST   | `/hooks/:agentId/:event`                 | Agent hooks       | Lifecycle hook payloads                               |
| POST   | `/mcp`                                   | Agent CLIs        | Team MCP server (Streamable HTTP)                     |
| WS     | `/ws?project=:id`                        | UI                | Event deltas and terminal streams                     |

**WebSocket messages**

```ts
// server → client
{ t: 'events', from: number, events: StoredEvent[] }        // batched every ~50 ms
{ t: 'term', agentId: string, data: string, history?: true } // subscribed terminals: history first (marked), then chunks every ~50 ms (ADR 0012, 0053)
{ t: 'limits', machine: MachineUsage, accounts: AccountUsage[] }
// client → server
{ t: 'sub-term', agentId: string } | { t: 'unsub-term', agentId: string }
{ t: 'resume-from', eventId: number }                         // after reconnect
```

Origin is checked on the WebSocket upgrade; requests from other origins or without the token get 401. Hook and MCP routes reject a token whose agent is stopped or belongs to another project. The WebSocket token travels as a subprotocol (`["kdsah-hq.v1", "bearer.<token>"]`), and the client's first message is `resume-from` with the snapshot's `lastEventId` (ADR 0005).

## 2.4 MCP tool schemas

Every Team MCP tool validates input with zod and checks the caller's role before touching state; a rejected call returns the reason so the agent can correct itself.

```ts
const TaskId = z.string().regex(/^M\d+-T\d+$/);
const RelPath = z
  .string()
  .min(1)
  .refine((p) => !p.startsWith("/") && !p.includes(".."));

export const createTask = z.object({
  milestoneId: z.string(),
  title: z.string().min(5).max(80),
  body: z.string().min(20), // what and why, not how-to essays
  role: z.enum([
    "frontend-dev",
    "backend-dev",
    "qa",
    "security-engineer",
    "reviewer",
  ]),
  files: z.array(RelPath).min(1), // paths or globs the task may change
  needs: z.array(TaskId).default([]),
  size: z.enum(["S", "M", "L"]), // L must be split unless justified
  acceptance: z.array(z.string().min(5)).min(1), // each becomes a test or a check
  shared: z.array(RelPath).default([]), // files that need a lock
});

export const proposeTeam = z.object({
  reason: z.string().min(20),
  agents: z
    .array(
      z.object({
        role: z.string(), // must exist in the catalog, else flagged custom
        count: z.number().int().min(1).max(4).default(1),
        type: z.enum(["always-on", "gate", "on-demand"]).optional(),
        cli: z.enum(["claude", "codex"]),
        modelTier: z.enum(["small", "medium", "large"]).optional(),
        joinAt: z.string().optional(), // milestone id
        why: z.string().min(10),
      }),
    )
    .min(1),
  parallelMax: z.number().int().min(1),
  estimate: z.object({
    milestones: z.number().int(),
    tokensByMilestone: z.array(z.enum(["low", "medium", "high"])),
  }),
});

export const sendMessage = z.object({
  to: z.string(), // agent id, 'lead' or 'user'
  kind: z.enum(["question", "handoff", "blocker", "decision", "info"]),
  threadId: z.string().optional(),
  body: z.string().min(1).max(4000),
});

export const writeHandoff = z.object({
  taskId: TaskId,
  summary: z.string().min(10),
  howToTest: z.array(z.string()).min(1),
  risky: z.array(z.string()).default([]),
  leftOut: z.array(z.string()).default([]),
});

export const requestAccess = z.object({
  kind: z.enum(["domain", "secret", "account"]),
  value: z.string(), // domain, secret NAME (never a value), service
  reason: z.string().min(10),
  taskId: TaskId.optional(),
});

export const submitGateReport = z.object({
  prNumber: z.number().int(),
  verdict: z.enum(["pass", "fail"]),
  findings: z.array(
    z.object({
      severity: z.enum(["critical", "high", "medium", "low", "note"]),
      file: RelPath.optional(),
      line: z.number().int().optional(),
      message: z.string(),
      fix: z.string().optional(),
    }),
  ),
});
```

Inputs for the §1.8 tools not shown here (`get_my_task`, `set_my_status`, `check_inbox`, `ask_user`, `read_plan`, `list_workers`, `set_priority`) are defined in ADR 0007; `create_milestone` (`milestoneId`, `title`, `goal`, `acceptance`) and `update_task` (`taskId`, `reason`, `remove`, any `create_task` field except `milestoneId`) in ADR 0025, which also adds `implements` (design sections, or task-list items with ADR 0038) and `sizeReason` (why an L task stays whole) to `create_task`, and upper limits per call (body ≤ 8000 characters, ≤ 200 `files`, ≤ 100 `shared`, ≤ 50 acceptance criteria of ≤ 500 characters). The planner tools write the lead's draft plan (ADR 0034): HQ numbers each task one past the highest number ever used in its milestone (a `taskNumbers` projection), `create_milestone` with `remove` and a `reason` drops an empty draft milestone, `update_task` changes draft tasks, and drafts a change (or cancellation) of an approved `todo` task that applies when the user approves the next proposal (ADR 0036), `set_priority` orders approved `todo` tasks only, every accepted draft change replies with the plan problems still open, and `read_plan` shows the lead its draft and those problems. Role checks live in one table (`tool → allowed roles`) in `daemon/mcp/acl.ts`; tests assert every tool has an entry. Validation errors are written in plain sentences ("Task M2-T07 has size L; split it or add a reason") because the agent reads them.

## 2.5 Scheduler and recovery algorithms

Both are pure functions over projections that return actions; the daemon executes the actions and records the results as events, so both are fully unit-testable.

**Scheduler tick** (runs on relevant events and every 5 s):

```text
tick(now):
  if project.paused or emergencyStop: return []
  slots = min(globalMachineFree, accountFree[each account], projectMaxParallel - running)
  ready = tasks where status = 'todo'
                and every need in task.needs has status 'done'
                and no path in task.files ∪ task.shared is locked by another task
  sort ready by (milestone.position, lead priority, size S<M<L, createdAt)
  for task in ready while slots > 0:
     agent = first idle, online, authed agent with role = task.role
             (prefer the agent that did this task's needs → warm context)
     if none: continue
     emit task.assigned(task, agent); take locks on task.shared; slots -= 1
  return assignments
```

Details (ADR 0027): a task holds its `files ∪ shared` from `assigned` until `ready_to_merge` or `blocked` ends (ADR 0023's holding states — these are the "locks"); a slot is used in `assigned`, `in_progress`, `checks` and `gates`; the machine limit counts every running agent across all projects (paused ones too), projects in their priority order (best effort); the lead's priority is `tasks.prioritized` (listed tasks first); ties go to the smaller, then the older task, then the id; an agent takes one task at a time (waiting for a merge counts) and gets branch `<agent>/<task-id>-<slug>` (§1.11). The daemon ticks every 5 s, independent of the PR poll; an agent that cannot be started gives its task back to `todo`.

**Gate pipeline** (on `pr.opened` or a new push):

```text
checks = runChecks(pr)                      # lint, typecheck, test, build
if checks.fail: send to author with output; rounds += 1; stop
dispatch(pr, gates required by the task's roles and the project)
when all gate reports arrive:
  any fail → back to author with findings; rounds += 1
  all pass → action.created(kind: 'merge', pr)   # user merges, or auto-merge setting
if rounds > maxRounds: escalate to lead; if still failing → action for the user
```

Checks (ADR 0029): HQ's checks clone fetches the PR head by commit id from the author's workspace and runs `project.json` `checks` (from the user's checkout), else the PR's `package.json` scripts of those names with the lockfile's frozen install first; a minimal environment with no secrets, 20 minutes per command and 45 per run, the output's tail quoted. The run happens outside the project's queue and applies only to the same task and PR head; red messages the author with the output. An sbx author's PR is not run on the host (OQ-21).

Gates (ADR 0030): every gate role the team has (QA, Security, Reviewer) reviews every PR, in parallel, at the PR's current head; HQ sends each run to an available agent of the role (idle first) with the handoff and wakes or starts it; `get_my_task` shows a gate agent its open reviews. `submit_gate_report` is accepted only from the agent the run went to, and the role file decides what blocks (`can_block`, `block_on`). The first fail goes back to the author with the findings (runs still open at that head are superseded by the next push); a gate's limit is the lower of its role's `escalation.max_rounds` and `maxGateRounds`; one failure past it tells the lead, the next opens one escalation item (its choices, ADR 0041: send back with a note — the gate's rounds start again; merge anyway — only when the newest push passed HQ's checks and no other gate failed on it; abandon).

**Recovery on daemon start or wake from sleep:**

```text
rebuild projections from latest snapshot + events since
for agent in agents where status in (working, idle, needs_input) and agent has an active task:   # ADR 0006
  alive = sessionHost.isAlive(agent)
  if not alive:
     restart session with resume prompt:
       task, last handoff, branch name, `git log` since base, open gate findings
     emit agent.state(restarted)
for task in tasks where status = 'in_progress':
  reconcile with git provider: branch pushed? PR open? merged?
  advance state to match (pr.opened / pr.merged events) — the provider is the truth for PRs
release locks held by tasks that are done, cancelled or reverted
resume rate-limited agents whose reset time has passed
```

**Watchdog** (every 60 s): no `tool.used` or status event for the role's idle window while `working` → nudge; still nothing after a second window → stop session, restart with resume prompt; third time → escalate to lead and create an action for the user. Window lengths live in the role file. Details (ADR 0031): activity is any event the agent records itself, and resets the strike; time asleep never counts; an offline agent with an active task is restarted twice, then escalated with its task back to `todo`; a stuck agent is left alone until it shows activity. Sleep is a wall-clock gap of more than a minute beyond the 15 s check, and runs every project's recovery pass.

## 2.6 Config files and agent workspace

Committed config lives in `<repo>/.kdsah-hq/`; machine and secret state lives in `~/.kdsah-hq/`; every file is validated by a zod schema with a `version` field and migrations.

| File                                   | Committed | Holds                                                                            |
| -------------------------------------- | --------- | -------------------------------------------------------------------------------- |
| `.kdsah-hq/project.json`               | Yes       | Project id, name, provider (optional until connected, ADR 0005), default branch, check commands, control mode, limits (mode and limits seed the project's settings; later edits apply only when the user accepts them in Settings, ADR 0043) |
| `.kdsah-hq/team.yaml`                  | Yes       | Approved team: agents, roles, CLI, model tier, account label (no secrets)        |
| `.kdsah-hq/network.yaml`               | Yes       | Network preset and project/role/agent allowlists (preset and project list seed the settings, ADR 0043) |
| `.kdsah-hq/skills-lock.json`           | Yes       | Third-party skills: source, skill, commit SHA, content hash                      |
| `.kdsah-hq/skills/`                    | Yes       | Project skills                                                                   |
| `.kdsah-hq/registry/`                  | Yes       | Project-confirmed stack registry entries                                         |
| `knowledge/`, `docs/prd/`              | Yes       | Project knowledge, PRD and spec                                                  |
| `~/.kdsah-hq/projects/<id>/project.db` | No        | Events and projections                                                           |
| `~/.kdsah-hq/global.db`                | No        | Projects, account metadata, global limits                                        |

```json
// .kdsah-hq/project.json
{
  "version": 1,
  "id": "shopkart-7f3a2c",
  "name": "ShopKart",
  "provider": { "kind": "github", "repo": "kumar/shopkart" },
  "defaultBranch": "main",
  "checks": {
    "lint": "pnpm lint",
    "typecheck": "pnpm typecheck",
    "test": "pnpm test",
    "build": "pnpm build"
  },
  "mode": "copilot",
  "limits": { "maxParallel": 3, "dailyBudgetUsd": 10, "maxGateRounds": 3, "maxAgents": 6, "allowedOnDemandRoles": ["pm"], "projectBudgetUsd": 100 }
}
```

**Per-agent workspace** (`~/.kdsah-hq/projects/<id>/agents/<agent>/`, a full clone):

```text
<agent>/
├── (the repo)
├── .kdsah-hq-role.md               # generated role file: mission, rules, task protocol, knowledge summary (ADR 0014)
├── .git/kdsah-hq/claude/settings.json  # hooks → bridge → /hooks/<agentId>/<event>, passed with --settings (Claude Code, ADR 0015)
├── .claude/skills/<name>/SKILL.md  # resolved skills (Claude Code)
├── .git/kdsah-hq/claude/mcp.json   # Team MCP entry with this agent's own token, --mcp-config --strict-mcp-config (Claude Code)
├── (Codex: no config file — MCP proxy and hooks passed as -c overrides; token in .git/kdsah-hq/agent.json, ADR 0016)
├── .agents/skills/<name>/SKILL.md  # resolved skills (Codex); what HQ copied is recorded in HQ's home (agents/<agent>.skills.json, ADR 0028)
└── .git/
    ├── info/exclude                # lists every generated file above
    └── hooks/pre-push, pre-commit, commit-msg  # default branch, --force, secrets, identity, HQ-Task trailer (ADR 0014)
```

HQ never creates or changes `CLAUDE.md`, `AGENTS.md` or any other file git may track — that would block merges and branch switches once upstream touches it. The role lives in `.kdsah-hq-role.md`, and the agent adapter makes its CLI read it next to the repo's own `CLAUDE.md`/`AGENTS.md` (ADR 0014). The clone's local git config sets HQ's author identity, its own `core.hooksPath` and no commit signing; `pre-push` re-checks every pushed commit. Workspace files are regenerated on every agent restart, so a manual edit there never drifts silently.

## 2.7 Core skill example: lead-planning

This is the reference shape for every core skill in `packages/skills/`: a short trigger description, hard rules, a procedure, a template, and the validation errors the lead should expect.

```markdown
---
name: lead-planning
description: Use when turning an approved spec into milestones and tasks, or re-planning the next milestone in KDSah-HQ.
---

# Planning milestones and tasks

## Hard rules

- Milestone 1 of an empty repo is always a walking skeleton: scaffold, one real page, DB connection, CI.
  Nothing runs in parallel before it merges.
- Define contracts (API shapes, DB schema, shared types) in an early task before splitting frontend and
  backend work.
- One task = one PR. If a task needs two PRs, it is two tasks.
- Every task lists the files it may change, its size (S/M/L), its role and at least one acceptance
  criterion a test or check can prove.
- Mark shared files (package.json, lockfiles, migrations, route indexes) in `shared` so HQ can lock them.
- Prefer S and M. An L task needs a one-line reason (`sizeReason`) or must be split.
- When the user gave an HLD/LLD, every task names the sections it implements (`implements`) and follows
  their contracts exactly; never plan work that contradicts the design.
- Plan as a senior expert of the project's domain: security, data integrity, migrations, performance and
  operability are tasks with acceptance criteria, not afterthoughts.
- Never assign tasks yourself; set priority. HQ's scheduler assigns.
- You never write application code.

## Procedure

1. Read `docs/prd/spec.md`, the user's design documents if any, and `knowledge/architecture.md`.
2. Draft milestones with `create_milestone`: each one ends in something the user can see and review.
   The same id again revises it; `remove` with a reason drops an empty draft milestone.
3. For the current milestone only, draft tasks with `create_task` using the template below.
4. Check the list: no cycles in `needs`, no two parallel tasks with overlapping `files`, every acceptance
   criterion testable, every design section the milestone needs is covered by a task.
5. Fix what HQ rejects with `update_task` (or remove and re-create), and resend.
   `update_task` on an approved task that has not started drafts a change (or, with `remove`, a
   cancellation); it applies once the user approves your next `propose_team`, and the task waits until then.
   `discard: true` withdraws a pending change.
6. If the team cannot cover these roles or this pace, call `propose_team`.

## Task template

- title: verb + object, under 80 characters ("Add cart page with quantity edit")
- body: what and why in 2–5 sentences; link spec sections
- role, size, files, shared, needs; `implements` (design sections, or list items `L3`) when a design or
  a task list was given
- acceptance: observable results ("POST /orders returns 201 and stores line items")

## Expected HQ rejections

- "… needs creates a cycle (…); reorder the needs" → reorder
- "…'s files overlap with approved task … (…); add a need on … or move the shared part into its own task"
  → add the need, or split the shared part out
- "… can run at the same time but both change …; add a need between them, or list the path in both
  tasks' shared" → order them, or mark the path shared in both
- "… has size L; split it or add a reason" → split, or set `sizeReason`
- "… needs …, which is not in the plan; fix the id or create that task" → fix the need
- "… needs … from a later milestone (…); reorder the tasks or the milestones" → reorder
- "… has no tasks; add its tasks before proposing the team" → plan the current milestone first
```

The other core skills (1.10.1) follow the same shape. Each has a fixture in `benchmarks/` so a change to its text is scored before release.

## 2.8 Errors, logging and testing

Errors are typed and human-readable, logs are structured and secret-free, and every core behaviour is provable without a real AI model.

**Errors.** One `HqError` class with a `code` (e.g. `SANDBOX_START_FAILED`), a plain-language `message`, and an optional `fix` (a command or a Settings link). The UI and CLI show `message` + `fix`; stack traces go only to logs. Adapter errors are wrapped at the adapter boundary so `core` never sees vendor error shapes.

**Logging.** pino, JSON lines to `~/.kdsah-hq/projects/<id>/logs/`, rotated daily. A redaction list covers tokens, keys, `Authorization` headers and anything from SecretStore. Log level per package via settings.

**Testing pyramid**

| Layer       | Tool                              | Covers                                                                                                                                  |
| ----------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Unit        | Vitest                            | Projections, scheduler, gate pipeline, watchdog, validators, ACL table                                                                  |
| Contract    | Vitest + recorded fixtures        | Each CLI adapter against real hook payloads and transcripts per supported CLI version; each git provider against recorded API responses |
| Scenario    | Fake-agent adapter                | Scripted agents walk full flows: PRD → plan → PRs → gates → merge; crash, sleep, rate limit, stuck, impersonation, out-of-scope write   |
| Integration | Local bare git remote + Lite mode | Real git, real hooks, fake model                                                                                                        |
| E2E UI      | Playwright                        | Setup wizard, Inbox approvals, office renders, hotkeys, emergency stop                                                                  |
| Performance | Playwright + scripted load        | 20 simulated agents, 10,000 events: fps, memory, latency budgets                                                                        |
| Benchmark   | Real agents, sample PRDs          | Plan quality, success rate, rounds, tokens, time; run before minor releases                                                             |

CI blocks a merge if unit, contract, scenario or E2E tests fail, or if a performance budget regresses by more than 10%.

---

# Part 3 — Build guide (for Claude Code)

Claude Code builds KDSah-HQ one phase at a time and one task per session, reading this file and `CLAUDE.md` from disk; each phase ends only when its gate demo passes.

## 3.1 Repo setup

```text
kdsah-hq/
├── CLAUDE.md                  ← project rules for Claude Code
├── docs/
│   ├── full-project.md        ← this file
│   ├── plans/                 ← one plan file per phase and per task
│   ├── adr/                   ← decisions that change the spec
│   └── open-questions.md
└── reference/jsm-hq/          ← optional, git-ignored, read-only reference
```

1. Create an empty repo `kdsah-hq` on GitHub and clone it.
2. Put `CLAUDE.md` at the root and this file at `docs/full-project.md`.
3. Create `docs/plans/`, `docs/adr/` and an empty `docs/open-questions.md`.
4. Optional: clone jsm-hq into `reference/jsm-hq/` and add `reference/` to `.gitignore`.
5. Commit, start Claude Code in the repo, paste the Phase 0 prompt (3.3).

Review every PR yourself before merging, and update the "Current phase" line in `CLAUDE.md` when a gate passes.

## 3.2 Working method

Every task follows the same six steps, and nothing is implemented before its plan is approved.

1. **Read.** Open only the sections of this file the task needs; list them in the plan.
2. **Plan.** Write `docs/plans/<phase>-<NN>-<slug>.md` (template below) and stop for approval. Plan mode is fine for this step.
3. **Implement.** Tests first for core logic; small commits; stay inside the files the plan lists.
4. **Verify.** Run lint, typecheck, unit and scenario tests; for UI, run the app and take screenshots.
5. **Document.** Update this file if behaviour was added, write an ADR if it deviates, add a changeset.
6. **Ship.** Open a PR linking the plan, with test output and screenshots; update the plan file to Done with follow-ups.

**Plan file template**

```markdown
# P0-03 Event store

Spec: full-project.md §1.5, §2.2
Goal: append-only SQLite event store with typed events and subscriptions.
Files: packages/core/src/events/\*, packages/shared/src/events.ts
Interfaces: EventStore (as in §2.2)
Tests: append/since ordering, transaction rollback, subscribe/unsubscribe, 10k events perf
Risks: better-sqlite3 prebuilds on Windows → CI job checks it
Status: Planned | In progress | Done
Stopped at / next step:
```

**ADR template** (`docs/adr/0001-<slug>.md`): Context, Decision, Consequences, Spec sections changed.

**Open questions** (`docs/open-questions.md`): one line each — question, why it blocks, suggested default. Claude Code proposes a default but does not build it until answered.

**Session hygiene.** One task per session; start a fresh session for the next task; when a session runs long, write the "Stopped at" line and continue in a new session with the resume prompt.

## 3.3 Phase prompts

Paste one prompt to start a phase; Claude Code first returns a phase plan for approval, then works task by task until the gate passes.

**Phase 0 — Foundations**

```text
Read CLAUDE.md. Then read docs/full-project.md sections 1.1, 1.2, 1.3, 1.4, 1.5, 1.17, 1.20,
1.21 (Phase 0), and 2.2, 2.3, 2.6, 2.8.

Write docs/plans/phase-0.md: break the Phase 0 checklist into ordered tasks, each one PR, with files,
interfaces, tests and acceptance. Include the fake-agent adapter design. Stop and show me the plan.

After I approve, do one task at a time using the Working method (3.2). Phase 0 is done only when a
scenario test proves the gate: a fake agent takes a scripted task to a merged PR on a local bare git
remote, and a daemon restart in the middle resumes correctly.
```

**Phase 1 — Agents and Git**

```text
Read CLAUDE.md, docs/plans/phase-0.md (what exists), and docs/full-project.md sections 1.6, 1.7, 1.8,
1.11, 1.13, 1.21 (Phase 1), and 2.2, 2.4, 2.6.

Write docs/plans/phase-1.md and stop for approval. Build adapters behind their interfaces, with
contract tests from recorded hook payloads and API responses. Gate: real Claude Code and Codex agents
each open a PR/MR on GitHub and on GitLab in sbx and Lite mode; scenario tests prove that
impersonation, writes outside task files, blocked domains and pushes to the default branch are stopped.
```

**Phase 2 — Orchestration**

```text
Read CLAUDE.md, the phase-0 and phase-1 plans, and docs/full-project.md sections 1.9, 1.10 (incl.
1.10.1), 1.12, 1.14, 1.21 (Phase 2), and 2.1, 2.4, 2.5, 2.7.

Write docs/plans/phase-2.md and stop for approval. Write all seven role files and every core skill
listed in 1.10.1 inside packages/skills, following the lead-planning example in 2.7. Scheduler, gates,
watchdog and recovery must be pure and unit-tested before wiring. Gate: the sample e-commerce PRD in
benchmarks/ goes from upload to two merged milestones with exactly four approval points, in Copilot
and in Autopilot.
```

**Phase 3 — Experience**

```text
Read CLAUDE.md, earlier phase plans, and docs/full-project.md sections 1.15, 1.16, 1.17, 1.18,
1.21 (Phase 3), and 2.1 (office looks per agent state), 2.3.

Write docs/plans/phase-3.md with a short design-system section first (tokens, palette, type, motion)
and stop for approval. Build data screens before the office; the office consumes the same event
stream. Gate: performance budgets met with 20 simulated agents; setup wizard works on macOS, Ubuntu
and Windows (experimental) in Playwright runs; screenshots in every UI PR.
```

**Phase 4 — Launch**

```text
Read CLAUDE.md, all phase plans, and docs/full-project.md sections 1.13, 1.19, 1.21 (Phase 4), 1.22.

Write docs/plans/phase-4.md and stop for approval. Build the benchmark runner and publish results,
write SECURITY.md, PRIVACY.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md, issue/PR templates and the
README with a demo GIF script. Set up Changesets and npm publish with provenance from CI.
Gate: v1.0.0 published on npm after I confirm name, trademark and licence checks.
```

**Resume prompt** (new session, same task)

```text
Read CLAUDE.md and docs/plans/<current plan file>. Continue from "Stopped at / next step".
Re-run the checks before changing anything, then carry on with the Working method (3.2).
```

## 3.4 Definition of done

A task is done only when every item below is true; paste this list into each PR description and tick it there.

- [ ] Behaviour matches the spec sections named in the plan, or an ADR explains the change
- [ ] Lint, typecheck, unit and scenario tests pass locally and in CI
- [ ] New behaviour has tests; no test skipped, weakened or deleted
- [ ] New events added to `shared/events.ts` with zod schema and projection handling
- [ ] Errors use `HqError` with a plain message and a fix where possible
- [ ] No secrets, tokens or real-account calls in code, tests, fixtures or logs
- [ ] New dependencies justified, licence-checked and pinned
- [ ] Spec, README (if user-facing) and changeset updated
- [ ] UI: light and dark, keyboard, reduced motion, Hindi and English strings, screenshots attached
- [ ] Performance budgets unchanged or better (Phase 3 onward)
- [ ] Plan file marked Done with follow-ups listed

**When reviewing a Claude Code PR, also ask:** Does `core` still do no I/O? Is any permission enforced only by prompt text? Did any interface from Part 2 change without an ADR? Would this still work after a daemon restart in the middle?
