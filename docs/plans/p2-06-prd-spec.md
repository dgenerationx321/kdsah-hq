# P2-06 Input ingest, lead start, spec (approval 1)

Spec: full-project.md §1.8, §1.9, §2.3; ADR 0025, 0037, 0038, 0039; OQ-18, OQ-19 (answered).
Goal: the user uploads a PRD, a design or a task list (Markdown, PDF, paste); HQ hires and starts the lead,
which writes the spec and sends it with `submit_spec`; the user approves it with answers or sends it back;
planning waits for approval 1.
Branch: `feat/p2-prd-spec`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Steps

1. `shared`: `submitSpec`, `spec.submitted`, upload and approval payloads, `SpecRow`; ACL row.
2. `core`: `spec` projection; `specPending` (planner and `propose_team`); `reconcileTeam` hires the lead.
3. `daemon`: input store and PDF text (pdfjs-dist 6.5.438, Apache-2.0, pinned); `.hq-input/` delivery;
   `POST /prd`, `GET /spec`; `submit_spec`; spec decisions; the lead's first prompt.
4. Tests: core (hiring), daemon (upload, PDF, spec flow over Team MCP and the passkey route).
5. ADR 0039, spec, changeset.
