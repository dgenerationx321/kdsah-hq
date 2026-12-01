# ADR 0012: Session host capabilities and terminal mirrors

Date: 2026-12-01 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-06)

## Context

§2.2's `SessionHost` has `start`, `write`, `onOutput`, `isAlive` and `kill`. Building the tmux and
node-pty hosts showed three gaps the spec implies but does not define:

- §1.6 says that on Windows "agents stop with the daemon and the UI says so" — the daemon needs to know
  which host it has and whether its sessions survive a restart.
- §1.16 says a reopened drawer shows history at once from a server-side `@xterm/headless` buffer. After
  a daemon restart (tmux sessions keep running) the new daemon has no buffer; it needs the session's
  recent output to seed one.
- §1.6 says only a fixed nudge is ever typed into a terminal; that rule belongs in the host itself.

## Decision

1. `SessionHost` gains `readonly kind: "tmux" | "pty" | "process"`, `readonly survivesRestart: boolean`
   and `recentOutput(agentId, maxBytes): Promise<string>` (the tail of the session's log, cut at a
   line start; empty when there is none).
2. Every host's `write` throws `VALIDATION_FAILED` for any text other than `WAKE_NUDGE`.
3. When the host does not survive a restart, the supervisor ends every session on daemon stop, and
   `ProjectSnapshot.sessions` (`{ kind, survivesRestart } | null`) tells the UI.
4. The daemon keeps one `@xterm/headless` mirror per running agent, fed from `onOutput` from the start
   of the session (or seeded from `recentOutput` after a restart), and serves it over the WebSocket
   (`sub-term` → the serialized buffer, then live `term` chunks every ~50 ms).
5. tmux runs on HQ's own socket with a clean environment, so the user's tmux and the daemon's
   environment never reach an agent.

## Consequences

- The fake process host reports `kind: "process"` and `survivesRestart: true`; tests keep using it.
- The UI (Phase 3) reads `sessions` from the snapshot; nothing else changes for API clients.

## Spec sections changed

§2.2 (`SessionHost`), §2.3 (snapshot `sessions`; terminal stream behaviour).
