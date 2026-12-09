import { RoleIdSchema, type RoleId } from "@kdsah-hq/shared";

/** Roles that take tasks (§1.8 "Workers"). */
export const WORKER_ROLES: readonly RoleId[] = [
  "frontend-dev",
  "backend-dev",
  "qa",
  "security-engineer",
  "reviewer",
];

/** Roles that review a PR and report on it (§1.8 `submit_gate_report`). */
export const GATE_ROLES: readonly RoleId[] = ["qa", "security-engineer", "reviewer"];

const ALL_ROLES: readonly RoleId[] = RoleIdSchema.options;
const LEAD: readonly RoleId[] = ["lead"];

/**
 * The one `tool → allowed roles` table (§2.4), a row for every §1.8 tool (a test checks this).
 * Tools the lead must never have (§1.8: create or stop agents, change budgets, grant network or
 * secrets, merge to the default branch) do not exist as tools at all; a test asserts that too.
 */
export const TOOL_ACL = {
  // The lead too, for its one task: the setup test run (OQ-32, ADR 0067).
  get_my_task: [...WORKER_ROLES, "lead"],
  set_my_status: ALL_ROLES,
  check_inbox: ALL_ROLES,
  send_message: ALL_ROLES,
  write_handoff: WORKER_ROLES,
  open_pr: [...WORKER_ROLES, "lead"],
  ask_user: ALL_ROLES,
  escalate_question: LEAD,
  request_access: ALL_ROLES,
  read_plan: ALL_ROLES,
  list_workers: LEAD,
  create_milestone: LEAD,
  create_task: LEAD,
  update_task: LEAD,
  propose_team: LEAD,
  set_priority: LEAD,
  submit_spec: LEAD,
  submit_milestone_review: LEAD,
  submit_gate_report: GATE_ROLES,
} as const satisfies Record<string, readonly RoleId[]>;

export type TeamTool = keyof typeof TOOL_ACL;

export const mayCall = (role: RoleId, tool: TeamTool): boolean => TOOL_ACL[tool].includes(role);
