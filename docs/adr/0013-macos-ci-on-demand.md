# ADR 0013: macOS CI on demand

Date: 2026-12-01 · Status: Accepted (decided by the user) · Phase plan: docs/plans/phase-1.md

## Context

- §1.19 asks that every release be tested on all three OSes, and CLAUDE.md made all four CI jobs
  (Ubuntu, macOS, Windows, bare Linux) a merge condition for every PR.
- The repository is private on GitHub's free plan: macOS minutes count 10× (Windows 2×) against the
  monthly allowance, and hosted macOS arm64 runners repeatedly were "not acquired … due to capacity
  constraints" — jobs waited 15 minutes and were cancelled without running any code, blocking merges.
- No one on the project has a Mac, and macOS can only be run legally on Apple hardware, so there is no
  local alternative.

## Decision

1. Pull requests run CI on Ubuntu (with real tmux for the session-host tests), Windows (real keychain, node-pty) and bare Linux.
   These three are the merge condition.
2. macOS runs in its own workflow (`macos`, manual trigger) with real tmux and the real keychain. It
   is run at every phase gate and before every release; a red macOS run blocks the gate or release,
   not day-to-day merges.
3. macOS-specific code paths stay covered by unit tests on every OS where possible (e.g. tmux argument
   building, socket-path limits), and the macOS run is part of the gate checklist.

## Consequences

- A macOS-only regression can land on master and is found at the next gate at the latest.
- §1.19's release rule is unchanged: releases are still tested on all three OSes.
- If the repository becomes public (free hosted runners) or a paid plan is used, macOS can return to
  the PR matrix by reverting this ADR.

## Spec sections changed

§1.19 (CI matrix: macOS on demand; the three-OS rule for releases is unchanged).
