# OQ-22 Escalation choices

Spec: full-project.md §1.9, §2.5; ADR 0030, ADR 0041; OQ-22 (answered).
Goal: the user decides an escalation item: send back with a note (rounds start again), merge anyway, or
abandon the task.
Branch: `feat/p2-escalation`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Steps

1. `shared`: `gate.reset`, `EscalationPayloadSchema`, `GateRunRow.reset`.
2. `core`: gate runs projection marks reset runs (v2); the pipeline counts only unreset failures and opens
   one item per decision round.
3. `daemon`: escalation decisions in the actions route; author and lead told and woken.
4. Tests: core (rounds after a reset), daemon (each choice over the passkey route).
5. ADR 0041, spec, changeset.
