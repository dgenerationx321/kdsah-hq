import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentIdentity, defaultBranch, installGitHooks, runGit } from "@kdsah-hq/adapters-git";
import {
  parseProjectJson,
  PROJECT_JSON_PATH,
  type Agent,
  type AgentAdapter,
} from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";
import { writeExcludeBlock } from "./exclude.js";
import { placeRoleFile, renderRoleFile } from "./role-file.js";

/**
 * The default branch the hooks protect: the project's committed setting in the user's checkout
 * (`.kdsah-hq/project.json`), else what the clone's `origin/HEAD` says.
 */
const branchToProtect = async (
  repoRoot: string | undefined,
  workspace: string,
): Promise<string> => {
  const path = repoRoot === undefined ? undefined : join(repoRoot, PROJECT_JSON_PATH);
  if (path !== undefined && existsSync(path)) {
    return parseProjectJson(readFileSync(path, "utf8")).defaultBranch;
  }
  return defaultBranch(workspace);
};

/**
 * A per-agent workspace (§1.4 `projects/<id>/agents/<agent>/`, §2.6): a full clone of the project's
 * remote — kept across restarts, so a restarted agent finds its branch and commits — plus, rewritten
 * on every start (so a manual edit never drifts, and a rotated token is delivered):
 * the adapter's generated files, the role file, the git hooks and identity, and the exclude block.
 * Lite and sbx sandboxes wrap this in Phase 1 (P1-11, P1-12).
 */
export const provisionWorkspace = async (input: {
  home: HqHome;
  projectId: string;
  agent: Agent;
  remote: string;
  adapter: AgentAdapter;
  /** The user's checkout (for `.kdsah-hq/project.json`); absent in some tests. */
  repoRoot?: string;
  projectName?: string;
}): Promise<string> => {
  const { agent, adapter } = input;
  const workspace = join(input.home.agentsDir(input.projectId), agent.id);
  if (!existsSync(join(workspace, ".git"))) {
    mkdirSync(dirname(workspace), { recursive: true, mode: 0o700 });
    await runGit(["clone", "--quiet", "--", input.remote, workspace], { cwd: dirname(workspace) });
  }
  await adapter.writeConfig(agent, workspace);
  const protectedBranch = await branchToProtect(input.repoRoot, workspace);
  const roleFiles = await placeRoleFile(
    workspace,
    adapter.roleFile,
    renderRoleFile({
      agent,
      projectName: input.projectName ?? input.projectId,
      defaultBranch: protectedBranch,
    }),
  );
  const identity = agentIdentity({
    agentId: agent.id,
    agentName: agent.name,
    projectId: input.projectId,
  });
  await installGitHooks({
    workspace,
    config: {
      agentId: agent.id,
      authorName: identity.name,
      authorEmail: identity.email,
      defaultBranch: protectedBranch,
    },
  });
  writeExcludeBlock(workspace, [...roleFiles, ...adapter.generatedFiles]);
  return workspace;
};
