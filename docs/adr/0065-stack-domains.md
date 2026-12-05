# ADR 0065: Detected stack domains are confirmed with the passkey before agents may reach them

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-13 (docs/plans/p3-13-setup-wizard.md)

## Context

§1.7's stack layer holds the docs and APIs of detected tools, "confirmed at setup". ADR 0028 detects
stacks (shipped registry plus the project's own entries) but left their domains out of every allowlist
until the user confirms them (OQ-20, answered: the suggested default). Open technical points: what records
a confirmation, whether it needs the passkey, what happens to domains detected later or no longer
detected, and where it sits in the wizard.

## Decision

1. **Event and projection.** `stack.domains.decided { decisions: [{ domain, stackId, decision: allow |
deny }] }` (actor user) and a `stackDomains` projection keyed by domain (newest decision wins). Denied
   domains are kept so they are not asked again. It is not part of `ProjectSettings`: those are measured
   against the committed files, and "use the files' values" must not drop a confirmation.
2. **In an allowlist only while detected and allowed.** The network service's stack layer is the
   project's detected domains (`SkillContext.stacksOf`, ADR 0028) that are `allowed`; a dependency removed
   from the project takes its domains with it, and a domain detected later stays pending — never added on
   its own. The stack layer counts for the balanced and open presets (§1.7). Detection failing leaves the
   layer empty (fails closed). A decision belongs to the stack that was decided: a domain now
   detected only by another stack (a project entry naming the same domain) is pending again. A stack
   removed and detected again comes back as decided.
3. **Where an entry comes from.** `GET /api/projects/:id/stack` says whether each stack is HQ's shipped
   entry or the project's own `.kdsah-hq/registry/<id>.yaml` (which anyone with push access can change;
   agents cannot write `.kdsah-hq`), so the wizard and Settings can flag project-supplied domains.
4. **The passkey for allowing.** Allowing a domain not allowed now widens what agents may reach, so it
   needs a passkey approval bound to exactly those decisions (`ApprovalBinding` `stack-domains`, a hash of
   the decisions sorted by domain; `POST /api/approvals/options { purpose: "stack-domains" }`), and
   `approval.confirmed` scope `stack` is recorded before the decision. Denying applies at once. Only
   detected domains of the named stack can be decided this way, each once per request.
5. **Routes.** `GET /api/projects/:id/stack` (stacks and each domain's status) and `POST
/api/projects/:id/stack/domains { decisions, approval? }`. The snapshot carries `stackDomains`; the
   Timeline lists the decision (access kind, audit view).
6. **In the wizard** the repository step shows the detected domains and the decision is made right after
   the passkey step (§1.17 step 7), since the passkey is created after the repository is connected.

## Consequences

- A project whose stack changes later shows new pending domains in Settings (P3-13 part B shows them in
  the wizard; Settings → Network can show the same list).
- The Lite proxy reads the allowlist per request and sbx sandboxes are re-synced (ADR 0019), so a decision
  reaches running agents without a restart.
