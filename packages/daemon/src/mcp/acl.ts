import { RoleIdSchema, type RoleId } from "@kdsah-hq/shared";

/** Roles that take tasks (§1.8 "Workers"). */
export const WORKER_ROLES: readonly RoleId[] = [
  "frontend-dev",
  "backend-dev",
  "qa",
  "security-engineer",
  "reviewer",
];

const ALL_ROLES: readonly RoleId[] = RoleIdSchema.options;

/**
 * The one `tool → allowed roles` table (§2.4). Every Team MCP tool must have a row (a test checks
 * this); Phase 1 adds the rest of §1.8's tools here.
 */
export const TOOL_ACL = {
  get_my_task: WORKER_ROLES,
  set_my_status: ALL_ROLES,
  write_handoff: WORKER_ROLES,
  check_inbox: ALL_ROLES,
} as const satisfies Record<string, readonly RoleId[]>;

export type TeamTool = keyof typeof TOOL_ACL;

export const mayCall = (role: RoleId, tool: TeamTool): boolean => TOOL_ACL[tool].includes(role);
