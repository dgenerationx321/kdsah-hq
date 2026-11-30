import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { runGit } from "@kdsah-hq/adapters-git";
import type { Agent, AgentAdapter } from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";

/**
 * A plain per-agent workspace (§1.4 `projects/<id>/agents/<agent>/`, §2.6): a full clone of the
 * project's remote plus the adapter's generated files. An existing clone is kept, so a restarted agent
 * finds its branch and commits; the generated files are rewritten on every start (§2.6), which also
 * delivers a rotated token. Lite and sbx sandboxes replace this in Phase 1.
 */
export const provisionWorkspace = async (input: {
  home: HqHome;
  projectId: string;
  agent: Agent;
  remote: string;
  adapter: AgentAdapter;
}): Promise<string> => {
  const workspace = join(input.home.agentsDir(input.projectId), input.agent.id);
  if (!existsSync(join(workspace, ".git"))) {
    mkdirSync(dirname(workspace), { recursive: true, mode: 0o700 });
    await runGit(["clone", "--quiet", "--", input.remote, workspace], { cwd: dirname(workspace) });
  }
  await input.adapter.writeConfig(input.agent, workspace);
  return workspace;
};
