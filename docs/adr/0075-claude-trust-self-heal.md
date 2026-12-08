# ADR 0075: A session held at Claude Code's trust question is restarted with its trust written again

Date: 2026-12-08 · Status: Accepted · Adds to OQ-14 (HQ marks a local agent's folder trusted)

## Context

Claude Code asks "Do you trust this folder?" the first time it runs in a folder, before any hook runs.
OQ-14 settled this: HQ writes the agent workspace's trust entry into Claude Code's config
(`~/.claude.json`) before a Lite agent starts.

In the user's first local run a third agent (Pooja) waited at the question anyway. Its entry was missing
from the file while the lead's and the other developer's entries were there, and HQ logged no write error.
Claude Code sessions that are already running rewrite that file from their own copy:

- the other agents;
- the user's own Claude Code.

That rewrite can drop an entry HQ added a moment before. The agent's terminal is read-only (HQ never types
into it, §1.6), so the user could not answer the question either.

## Decision

1. The claude-code adapter reads the trust back: `isClaudeFolderTrusted(config, dir)`. It returns
   `undefined` for a file it cannot read, and HQ never acts on that guess. `AgentAdapter.startBlocked`
   (optional) says whether a local session is held because the entry is gone.
2. The supervisor records when each session started and with which prompt. In each scheduler pass, it
   checks an agent that is still `provisioning` (never reported in) after `startCheckMs` (default 20 s).
   If its session is alive and its adapter says the start is blocked, HQ restarts it:
   - `startAgentNow` writes the config again, so the trust comes back;
   - the session starts with the same prompt;
   - at most once a minute and three times per agent;
   - after that HQ logs once and leaves the agent to the watchdog.
3. Details from the review:
   - a session that reports in clears the agent's repair count, so a later loss gets three tries again;
   - the agent's status is read again after the checks (hooks are not queued), so a session that
     reported in meanwhile is never killed;
   - the cheap limits come before reading the config, which is often megabytes;
   - one failed restart (a pause, a passkey reset) is logged and does not stop the other agents' checks;
   - the give-up log tells the user to close other Claude Code windows and restart HQ (the terminal is
     read-only);
   - a session reattached after a daemon restart has no recorded start, so it is not checked (recovery
     and the watchdog own it).
4. Nothing else changes: sbx agents (their own Claude Code config in the VM) and other CLIs never report a
   blocked start.

## Consequences

An agent caught by the rewrite race starts about 20 s later instead of never. If the race keeps winning,
the watchdog and the log say so. A durable fix would need Claude Code to read trust from somewhere HQ
alone writes; none is documented.
