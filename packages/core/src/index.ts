export const PACKAGE_NAME = "@kdsah-hq/core";

export {
  createEventStore,
  type AppendParticipant,
  type EventStoreDeps,
} from "./events/event-store.js";
export { readEvents } from "./events/read.js";
export { createSubscriberHub, type SubscriberHub } from "./events/subscribers.js";
export * from "./projections/index.js";
export * from "./projections/view.js";
export { eventsForChecks, eventsForGates } from "./flow/gate-flow.js";
export { mergeRisks, type MergeRisk } from "./flow/merge-risk.js";
export { reconcilePrs, taskIdFromTitle, type ReconcileState } from "./flow/reconcile-prs.js";
export { planRecovery, resumePrompt, type RecoveryAction } from "./recovery/plan.js";
export { deliveryEvents, formatForAgent, inboxFor } from "./messaging/inbox.js";
export * from "./guards/index.js";
export * from "./plan/index.js";
export { wideningChanges, wideningReasons, type Widening } from "./settings/widening.js";
export { lobbySummary, runningAgents, RUNNING_STATUSES, type LobbyInput } from "./lobby/summary.js";
export { baseAllowlist, gitHostOf } from "./network/base.js";
export {
  allowedDomains,
  effectiveAllowlist,
  expiredGrants,
  isExfilRisk,
  type AllowEntry,
  type AllowLayer,
  type Allowlist,
  type AllowlistInput,
} from "./network/allowlist.js";
export {
  MAX_SKILLS,
  PROTOCOL_SKILL,
  resolveSkills,
  type ProjectSkillRef,
  type ResolvedSkill,
  type SkillInput,
  type SkillLayer,
  type SkillOrigin,
  type SkillResolution,
} from "./skills/resolve.js";
export { diffSkillFiles, type SkillDiff, type SkillFiles } from "./skills/diff.js";
export {
  detectStacks,
  mergeRegistry,
  type DetectedStack,
  type StackManifest,
} from "./stack/detect.js";
export { summarizeKnowledge, type KnowledgeFiles } from "./knowledge/summary.js";
export * from "./scheduler/index.js";
export {
  evaluateReport,
  planGates,
  requiredGates,
  type GateDispatch,
  type GatePlan,
  type GateRoleRules,
  type ReportOutcome,
  type ReviewGate,
} from "./flow/gate-pipeline.js";
export { scanWatchdog, sleptBetween, type WatchdogDecision } from "./recovery/watchdog.js";
export { MAX_MODEL_ID, ratesFor, sumByModel, usdOf, type ModelRates } from "./cost/price.js";
export {
  budgetDecisions,
  overBudget,
  type BudgetDecision,
  type BudgetScope,
} from "./cost/budget.js";
export {
  DEFAULT_RATE_LIMIT_WAIT_MS,
  rateLimitPauses,
  rateLimitResumes,
  type RateLimitPause,
} from "./recovery/ratelimit.js";
