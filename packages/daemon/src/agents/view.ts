import type { AgentRow, AgentView } from "@kdsah-hq/shared";

/** The token hash stays inside the daemon (§1.13); clients get everything else. */
export const toAgentView = (row: AgentRow): AgentView => {
  const view: Partial<AgentRow> = { ...row };
  delete view.tokenHash;
  return view as AgentView;
};
