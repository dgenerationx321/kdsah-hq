import { z } from "zod";
import { DomainSchema } from "../config/network-yaml.js";
import { AgentIdSchema, OpaqueIdSchema, TaskIdSchema, TimestampSchema } from "../ids.js";
import { sentenceFor } from "../errors.js";
import { defineEvent } from "./common.js";

/**
 * Access requests and grants (§1.7, §1.8 `request_access`) and agent sign-in (§1.6), ADR 0007.
 * A request becomes an Inbox item; the user's decision becomes a grant with an optional expiry, and
 * an expired or withdrawn grant is revoked by its own event so projections never read the clock.
 */

/** What an agent can ask for (§2.4 `requestAccess.kind`). */
export const AccessKindSchema = z.enum(["domain", "secret", "account"]);
export type AccessKind = z.infer<typeof AccessKindSchema>;

/** A secret is always asked for by NAME; the value never passes through an agent (§2.4). */
export const SecretNameSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, {
  error: "must be a secret name like STRIPE_KEY (the name only, never the value)",
});

/** Services an account can be connected for (§1.5 `accounts.provider`). */
export const AccountProviderSchema = z.enum([
  "anthropic",
  "openai",
  "github",
  "gitlab",
  "telegram",
]);
export type AccountProvider = z.infer<typeof AccountProviderSchema>;

/** How long a grant lasts, as the user picks it in the Inbox (§1.7 request flow). */
export const AccessScopeSchema = z.enum(["hour", "agent", "project"]);
export type AccessScope = z.infer<typeof AccessScopeSchema>;

const VALUE_SCHEMA = {
  domain: DomainSchema,
  secret: SecretNameSchema,
  account: AccountProviderSchema,
} as const satisfies Record<AccessKind, z.ZodType<string>>;

/** The requested value must fit its kind: a bare domain, a secret name or an account service. */
const valueFitsKind = (event: { kind: AccessKind; value: string }, ctx: z.RefinementCtx): void => {
  const result = VALUE_SCHEMA[event.kind].safeParse(event.value);
  const issue = result.error?.issues[0];
  if (issue !== undefined) {
    ctx.addIssue({ code: "custom", path: ["value"], message: sentenceFor(issue) });
  }
};

export const AccessRequested = defineEvent("access.requested", {
  requestId: OpaqueIdSchema,
  /** The Inbox item the user resolves. */
  actionId: OpaqueIdSchema,
  agentId: AgentIdSchema,
  taskId: TaskIdSchema.optional(),
  kind: AccessKindSchema,
  value: z.string().min(1).max(253),
  reason: z.string().min(10).max(2000),
}).superRefine(valueFitsKind);

export const AccessGranted = defineEvent("access.granted", {
  grantId: OpaqueIdSchema,
  /** Absent for grants the user makes without a request (e.g. from Settings). */
  requestId: OpaqueIdSchema.optional(),
  kind: AccessKindSchema,
  value: z.string().min(1).max(253),
  scope: AccessScopeSchema,
  /** The agent the grant is for; absent only for project-wide grants. */
  agentId: AgentIdSchema.optional(),
  /** Required for one-hour grants; the expiry sweeper revokes the grant then. */
  expiresAt: TimestampSchema.optional(),
}).superRefine((event, ctx) => {
  valueFitsKind(event, ctx);
  if (event.scope === "project" && event.agentId !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["agentId"],
      message: "must be absent for a project-wide grant",
    });
  }
  if (event.scope !== "project" && event.agentId === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["agentId"],
      message: `is required for scope ${event.scope}`,
    });
  }
  if (event.scope !== "hour" && event.expiresAt !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["expiresAt"],
      message: `must be absent for scope ${event.scope}: only one-hour grants expire`,
    });
  }
  if (event.scope === "hour" && event.expiresAt === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["expiresAt"],
      message: "is required for a one-hour grant",
    });
  }
});

export const AccessRevoked = defineEvent("access.revoked", {
  grantId: OpaqueIdSchema,
  reason: z.enum(["expired", "user"]),
});

/** One step of an agent's first CLI login (§1.6 "Sign in agents" queue). */
export const AccountSignin = defineEvent("account.signin", {
  agentId: AgentIdSchema,
  accountId: OpaqueIdSchema,
  status: z.enum(["needed", "started", "done", "failed"]),
  /** A plain status line written by HQ from redacted CLI output (login output may hold device codes). */
  detail: z.string().min(1).max(500).optional(),
});

/**
 * A request the Lite proxy refused (§1.7 visibility: the log of blocked requests, with one-click
 * "request on the agent's behalf"); at most once per agent and host per minute (ADR 0018).
 */
export const NetworkBlocked = defineEvent("network.blocked", {
  agentId: AgentIdSchema,
  /** The host as the client asked for it (a domain or an IP address). */
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535).optional(),
  via: z.enum(["proxy", "sbx"]),
});

/**
 * HQ handed an agent's git the project's repository token through the credential helper (§1.11,
 * ADR 0018): the audit trail of every issuance (the token itself is never in an event).
 */
export const CredentialIssued = defineEvent("credential.issued", {
  agentId: AgentIdSchema,
  host: z.string().min(1).max(253),
});

/** One detected stack domain the user allowed or denied (OQ-20). */
export const StackDomainDecisionSchema = z.strictObject({
  domain: DomainSchema,
  /** The stack registry entry that names the domain. */
  stackId: z.string().min(1).max(100),
  decision: z.enum(["allow", "deny"]),
});
export type StackDomainDecision = z.infer<typeof StackDomainDecisionSchema>;

/**
 * The user decided on detected stack domains (§1.7 "confirmed at setup", OQ-20, ADR 0065): allowed ones
 * join the stack layer of every agent's allowlist (balanced and open presets); denied ones are kept so
 * they are not asked again. Allowing needs the passkey (`approval.confirmed` scope `stack` first).
 */
export const StackDomainsDecided = defineEvent("stack.domains.decided", {
  decisions: z.array(StackDomainDecisionSchema).min(1).max(200),
});

export const accessEvents = [
  AccessRequested,
  AccessGranted,
  AccessRevoked,
  AccountSignin,
  NetworkBlocked,
  CredentialIssued,
  StackDomainsDecided,
] as const;

/** Why `value` does not fit `kind` (a plain sentence for the agent), or undefined if it fits. */
export const accessValueProblem = (kind: AccessKind, value: string): string | undefined => {
  const issue = VALUE_SCHEMA[kind].safeParse(value).error?.issues[0];
  return issue === undefined ? undefined : `The ${kind} ${sentenceFor(issue)}`;
};
