import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "@kdsah-hq/adapters-git";
import { cloneRemote, commitFile, createBareRemote } from "@kdsah-hq/adapters-git/testing";
import { AgentIdSchema } from "@kdsah-hq/shared";
import { writeExcludeBlock } from "./exclude.js";
import { renderRoleFile, ROLE_FILE, writeRoleFile } from "./role-file.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const setup = async () => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-ws-"));
  dirs.push(dir);
  const bare = await createBareRemote({ dir });
  const workspace = await cloneRemote(bare, join(dir, "meera"));
  const upstream = await cloneRemote(bare, join(dir, "upstream"));
  return { workspace, upstream };
};

const role = renderRoleFile({
  agent: { id: AgentIdSchema.parse("meera"), name: "Meera", role: "frontend-dev" },
  projectName: "ShopKart",
  defaultBranch: "main",
});

const git = (cwd: string, args: string[]) => runGit(args, { cwd });
const status = async (workspace: string) =>
  (await git(workspace, ["status", "--porcelain"])).stdout.trim();

describe("role file (§2.6, ADR 0014)", () => {
  it("says who the agent is, how to work and what never to do", () => {
    expect(role).toContain("# Meera — frontend-dev on ShopKart");
    expect(role).toContain("meera/<task-id>-<slug>");
    expect(role).toContain("Never push to `main`");
    expect(role).toContain("merge it into your branch (never rebase pushed commits)");
  });

  it("is HQ's own excluded file; the repo's CLAUDE.md and AGENTS.md are never touched", async () => {
    const { workspace } = await setup();
    await commitFile(workspace, "CLAUDE.md", "# Repo rules\n");
    writeExcludeBlock(workspace, writeRoleFile(workspace, role));
    expect(readFileSync(join(workspace, ROLE_FILE), "utf8")).toBe(role);
    expect(readFileSync(join(workspace, "CLAUDE.md"), "utf8")).toBe("# Repo rules\n");
    expect(await status(workspace)).toBe("");
  });

  it("never blocks merging when upstream adds or changes the repo's own role files", async () => {
    const { workspace, upstream } = await setup();
    writeExcludeBlock(workspace, writeRoleFile(workspace, role));
    await commitFile(upstream, "CLAUDE.md", "# New rules\n");
    await commitFile(upstream, "AGENTS.md", "# Agents\n");
    await git(upstream, ["push", "--quiet", "origin", "main"]);
    await git(workspace, ["pull", "--quiet", "--ff-only", "origin", "main"]);
    expect(readFileSync(join(workspace, "CLAUDE.md"), "utf8")).toMatch(/^# New rules\r?\n$/u);
    writeExcludeBlock(workspace, writeRoleFile(workspace, role)); // the next start
    expect(await status(workspace)).toBe("");
  });
});

describe("exclude block (§2.6)", () => {
  it("replaces its own block on every start and keeps the user's lines", async () => {
    const { workspace } = await setup();
    const file = join(workspace, ".git", "info", "exclude");
    writeFileSync(file, "# mine\n*.log\n");
    writeExcludeBlock(workspace, ["CLAUDE.md", ".mcp.json"]);
    writeExcludeBlock(workspace, [ROLE_FILE, ".fake-agent/", ROLE_FILE, "odd [name]*.md"]);
    const text = readFileSync(file, "utf8");
    expect(text.startsWith("# mine\n*.log\n")).toBe(true);
    expect(text).toContain(`/${ROLE_FILE}\n/.fake-agent/\n/odd \\[name\\]\\*.md\n`);
    expect(text).not.toContain("/CLAUDE.md");
    expect(text.match(/>>> kdsah-hq/gu)).toHaveLength(1);
  });

  it("keeps the user's lines after a block whose end marker was lost", async () => {
    const { workspace } = await setup();
    const file = join(workspace, ".git", "info", "exclude");
    writeFileSync(
      file,
      "# >>> kdsah-hq generated files (rewritten on every agent start)\n/x\nmine.txt\n",
    );
    writeExcludeBlock(workspace, [ROLE_FILE]);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("mine.txt");
    expect(text.match(/>>> kdsah-hq/gu)).toHaveLength(1);
  });
});
