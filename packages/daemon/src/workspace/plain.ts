import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tokenFilePath, VM_GIT_HOOK, vmPath } from "@kdsah-hq/adapters-agent";
import { agentIdentity, defaultBranch, installGitHooks, runGit } from "@kdsah-hq/adapters-git";
import { summarizeKnowledge } from "@kdsah-hq/core";
import {
  parseProjectJson,
  PROJECT_JSON_PATH,
  type Agent,
  type AgentAdapter,
  type Logger,
} from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";
import type { AgentSkills, SkillContext } from "../skills/context.js";
import { deliverSkills, manifestPaths } from "../skills/deliver.js";
import { writeExcludeBlock } from "./exclude.js";
import { renderRoleFile, writeRoleFile } from "./role-file.js";
import { deliverInput } from "../projects/input.js";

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
  /** HQ's address as the agent reaches it; an sbx agent's git hooks call it (ADR 0072). */
  hqUrl?: string;
  /** The user's checkout (for `.kdsah-hq/project.json`); absent in some tests. */
  repoRoot?: string;
  projectName?: string;
  /** Skill delivery (§1.10.1): skills, role mission, stack and knowledge; needs `repoRoot`. */
  skills?: SkillContext;
  logger?: Logger;
}): Promise<string> => {
  const { agent, adapter } = input;
  const workspace = join(input.home.agentsDir(input.projectId), agent.id);
  if (!existsSync(join(workspace, ".git"))) {
    mkdirSync(dirname(workspace), { recursive: true, mode: 0o700 });
    await runGit(["clone", "--quiet", "--", input.remote, workspace], { cwd: dirname(workspace) });
  }
  await adapter.writeConfig(agent, workspace);
  const protectedBranch = await branchToProtect(input.repoRoot, workspace);
  let planned: AgentSkills | undefined;
  let skillPaths: string[] = [];
  if (input.skills !== undefined && input.repoRoot !== undefined) {
    // Skills help an agent; a broken file in the repository must never stop it from starting.
    const manifestPath = join(input.home.agentsDir(input.projectId), `${agent.id}.skills.json`);
    try {
      planned = await input.skills.forAgent({ repoRoot: input.repoRoot, agent });
      const delivered = await deliverSkills({
        workspace,
        skillsDir: adapter.skillsDir,
        skills: planned.deliverables,
        manifestPath,
      });
      skillPaths = delivered.paths;
      const warnings = [...planned.warnings, ...delivered.warnings];
      if (warnings.length > 0) {
        input.logger?.warn(
          { agentId: agent.id, warnings },
          "some skills were not delivered as asked",
        );
      }
    } catch (error) {
      skillPaths = manifestPaths(manifestPath);
      input.logger?.warn(
        { err: error, agentId: agent.id },
        "skills could not be delivered; the agent starts with its role file only",
      );
    }
  }
  const roleFiles = writeRoleFile(
    workspace,
    renderRoleFile({
      agent,
      projectName: input.projectName ?? input.projectId,
      defaultBranch: protectedBranch,
      ...(planned?.role === undefined
        ? {}
        : { mission: planned.role.mission, checklist: planned.role.checklist }),
      ...(planned === undefined
        ? {}
        : { stacks: planned.stacks, knowledge: summarizeKnowledge(planned.knowledge) }),
    }),
  );
  const identity = agentIdentity({
    agentId: agent.id,
    agentName: agent.name,
    projectId: input.projectId,
  });
  // Inside an sbx VM there is no Node and HQ's paths do not exist: the hooks ask HQ to run the checks
  // on the host, in this clone (ADR 0072).
  const vm =
    agent.sandboxMode === "sbx" && input.hqUrl !== undefined
      ? {
          hqUrl: input.hqUrl,
          agentId: agent.id,
          tokenFile: vmPath(tokenFilePath(workspace)),
          script: vmPath(join(workspace, VM_GIT_HOOK)),
          hooksPath: vmPath(join(workspace, ".git", "hooks")),
        }
      : undefined;
  await installGitHooks({
    workspace,
    config: {
      agentId: agent.id,
      authorName: identity.name,
      authorEmail: identity.email,
      defaultBranch: protectedBranch,
    },
    ...(vm === undefined ? {} : { vm }),
  });
  // The project's input and spec, to read (ADR 0039); never committed.
  const delivered = deliverInput(input.home, input.projectId, workspace);
  writeExcludeBlock(workspace, [
    ...roleFiles,
    ...adapter.generatedFiles,
    ...skillPaths,
    ...(delivered === undefined ? [] : [delivered]),
  ]);
  return workspace;
};
