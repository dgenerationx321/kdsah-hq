# P2-10 Checks runner

Spec: full-project.md §1.9, §2.5 (gate pipeline: checks first), §1.12; ADR 0029; OQ-21.
Goal: HQ's own clone at the PR head runs the project's lint, typecheck, test and build (from
`project.json`, or detected), bounded in time and output; red goes back to the author with the output.
Branch: `feat/p2-checks`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Design (ADR 0029)

- `daemon/checks/commands.ts`: the commands (project.json, else package.json scripts) and the install step.
- `daemon/checks/exec.ts`: one command — shell, minimal env, timeout with process-tree kill, output tail.
- `daemon/checks/clone.ts`: the checks clone at the PR head, fetched from the author's workspace.
- `daemon/checks/runner.ts`: `GateRunner.runChecks` per project (one run at a time; sbx authors noted).
- `core/flow/gate-flow.ts`: a failed run also messages the author with the output.
- Supervisor: checks run outside the queue; the result applies only to the same task and PR head.
- Real wiring: the checks runner replaces the pass-through runner.

## Tests

- Commands: project.json wins per check; detection by lockfile; none → pass with a note.
- Exec: exit codes, output tail, timeout kills the tree, env carries no HQ variables.
- Clone: checks out exactly the PR head; refuses a head the author's workspace does not have.
- Runner: first failure stops; sbx author not run; findings and the author's message.
- Flow: a red run sends the task back with the output; a stale head result is dropped; green continues.
