import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "@kdsah-hq/adapters-git";
import { AgentIdSchema } from "@kdsah-hq/shared";
import { cloneRemote, commitFile, createBareRemote } from "@kdsah-hq/adapters-git/testing";
import { writeExcludeBlock } from "./exclude.js";
import { placeRoleFile, renderRoleFile, SIDE_ROLE_FILE } from "./role-file.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const clone = async (withOwnClaudeMd = false) => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-ws-"));
  dirs.push(dir);
  const bare = await createBareRemote({ dir });
  const workspace = await cloneRemote(bare, join(dir, "meera"));
  if (withOwnClaudeMd) await commitFile(workspace, "CLAUDE.md", "# Repo rules\n\nUse tabs.\n");
  return workspace;
};

const role = renderRoleFile({
  agent: { id: AgentIdSchema.parse("meera"), name: "Meera", role: "frontend-dev" },
  projectName: "ShopKart",
  defaultBranch: "main",
});

const status = async (workspace: string) =>
  (await runGit(["status", "--porcelain"], { cwd: workspace })).stdout.trim();

describe("role file (§2.6)", () => {
  it("says who the agent is, how to work and what never to do", () => {
    expect(role).toContain("# Meera — frontend-dev on ShopKart");
    expect(role).toContain("meera/<task-id>-<slug>");
    expect(role).toContain("Never push to `main`");
    expect(role).toContain("get_my_task");
  });

  it("is written at the root when the repo has none, and excluded from git", async () => {
    const workspace = await clone();
    const generated = await placeRoleFile(workspace, "CLAUDE.md", role);
    expect(generated).toEqual(["CLAUDE.md"]);
    writeExcludeBlock(workspace, generated);
    expect(readFileSync(join(workspace, "CLAUDE.md"), "utf8")).toBe(role);
    expect(await status(workspace)).toBe("");
  });

  it("never overwrites the repo's own file: includes the role once, invisibly to git", async () => {
    const workspace = await clone(true);
    for (let start = 0; start < 3; start += 1) {
      const generated = await placeRoleFile(workspace, "CLAUDE.md", role);
      expect(generated).toEqual([SIDE_ROLE_FILE]);
      writeExcludeBlock(workspace, generated);
    }
    const own = readFileSync(join(workspace, "CLAUDE.md"), "utf8");
    expect(own.startsWith("# Repo rules\n\nUse tabs.\n")).toBe(true);
    expect(own.match(/@\.kdsah-hq-role\.md/gu)).toHaveLength(1);
    expect(readFileSync(join(workspace, SIDE_ROLE_FILE), "utf8")).toBe(role);
    expect(await status(workspace)).toBe("");
  });

  it("points Codex at the side file in plain words", async () => {
    const workspace = await clone();
    await commitFile(workspace, "AGENTS.md", "# Agents\n");
    await placeRoleFile(workspace, "AGENTS.md", role);
    expect(readFileSync(join(workspace, "AGENTS.md"), "utf8")).toContain(
      `Also read and follow ${SIDE_ROLE_FILE}`,
    );
  });
});

describe("exclude block (§2.6)", () => {
  it("replaces its own block on every start and keeps the user's lines", async () => {
    const workspace = await clone();
    const file = join(workspace, ".git", "info", "exclude");
    writeFileSync(file, "# mine\n*.log\n");
    writeExcludeBlock(workspace, ["CLAUDE.md", ".mcp.json"]);
    writeExcludeBlock(workspace, ["AGENTS.md", ".fake-agent/", "AGENTS.md"]);
    const text = readFileSync(file, "utf8");
    expect(text.startsWith("# mine\n*.log\n")).toBe(true);
    expect(text).toContain("/AGENTS.md\n/.fake-agent/\n");
    expect(text).not.toContain("/CLAUDE.md");
    expect(text.match(/>>> kdsah-hq/gu)).toHaveLength(1);
  });
});
