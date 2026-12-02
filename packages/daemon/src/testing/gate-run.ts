#!/usr/bin/env node
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  AgentCliSchema,
  HqError,
  isHqError,
  SandboxModeSchema,
  type Logger,
} from "@kdsah-hq/shared";
import { mintAgentToken } from "../agents/tokens.js";
import { resolveHome } from "../home.js";
import { readDaemonFile } from "../lifecycle/daemon-file.js";
import { pingDaemon } from "../lifecycle/discover.js";
import { openProjectRuntime } from "../projects/runtime.js";

/**
 * GATE-RUN TOOL (P1-16, test-only, docs/runbooks/phase-1-gate.md). Phase 1 has no way yet to hire an
 * agent or create a task — the lead's planning and the team approval come in Phase 2 — so for the
 * real-account gate run this tool writes those events into a registered project through HQ's own event
 * store while the daemon is stopped; the daemon then starts the agent on its next start (§2.5). It also
 * prints the evidence the runbook records. Never part of the product; not a published bin.
 *
 *   node packages/daemon/dist/testing/gate-run.js seed --project <id> --agent <id> --cli codex
 *        --sandbox lite --role backend-dev --task M1-T01 --title "…" --files src/hello.txt
 *   node packages/daemon/dist/testing/gate-run.js evidence --project <id>
 */

const quiet: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};

const main = async (): Promise<void> => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      project: { type: "string" },
      agent: { type: "string" },
      cli: { type: "string" },
      sandbox: { type: "string" },
      role: { type: "string", default: "backend-dev" },
      task: { type: "string", default: "M1-T01" },
      title: { type: "string", default: "Add a greeting file" },
      files: { type: "string", default: "src/hello.txt" },
    },
  });
  const command = positionals[0];
  const home = resolveHome();
  const projectId = values.project;
  if (projectId === undefined || !existsSync(home.projectDb(projectId))) {
    throw new HqError("VALIDATION_FAILED", "Give --project with the id of a registered project", {
      fix: "Run npx kdsah-hq in the repository first; its output names the project id.",
    });
  }
  const runtime = openProjectRuntime({
    home,
    projectId,
    clock: { now: () => new Date() },
    logger: quiet,
  });
  try {
    if (command === "seed") {
      const info = readDaemonFile(home.daemonJson);
      if (info !== undefined && (await pingDaemon(info))) {
        throw new HqError("CONFLICT", "Stop the daemon first (npx kdsah-hq stop)", {
          fix: "This tool writes to the project's event log, which only one process may do.",
        });
      }
      const agentId = values.agent ?? "";
      const cli = AgentCliSchema.parse(values.cli);
      const sandboxMode = SandboxModeSchema.parse(values.sandbox);
      // A worker takes the task (the lead plans; Phase 2).
      const role = z
        .enum(["frontend-dev", "backend-dev", "qa", "security-engineer", "reviewer"])
        .parse(values.role);
      const branch = `${agentId}/${values.task}-gate-run`;
      runtime.store.appendMany(
        [
          {
            type: "agent.hired",
            agentId: agentId as never,
            name: agentId,
            role,
            cli,
            modelTier: "medium",
            sandboxMode,
            tokenHash: mintAgentToken().tokenHash,
          },
          {
            type: "task.created",
            taskId: values.task as never,
            milestoneId: "M1" as never,
            title: values.title,
            body: `Gate run: ${values.title}. Open a pull request when done.`,
            role,
            files: values.files.split(","),
            needs: [],
            size: "S",
            acceptance: [values.title],
            shared: [],
          },
          {
            type: "task.assigned",
            taskId: values.task as never,
            agentId: agentId as never,
            branch,
          },
        ],
        { actor: "hq" },
      );
      process.stdout.write(
        `Seeded ${agentId} (${cli}, ${sandboxMode}) with ${values.task} on ${branch}. Start HQ: npx kdsah-hq\n`,
      );
    } else if (command === "evidence") {
      const tasks = runtime.engine.state("tasks");
      const agents = runtime.engine.state("agents");
      const evidence = {
        projectId,
        at: new Date().toISOString(),
        agents: Object.values(agents).map((a) => ({
          id: a.id,
          cli: a.cli,
          sandboxMode: a.sandboxMode,
          status: a.status,
        })),
        tasks: Object.values(tasks).map((t) => ({
          id: t.id,
          status: t.status,
          assignee: t.assignee,
          prNumber: t.prNumber,
        })),
        prs: [...runtime.store.since(0, { types: ["pr.opened", "pr.merged"] })],
        denials: [...runtime.store.since(0, { types: ["tool.used"] })].filter(
          (e) => e.type === "tool.used" && e.decision === "denied",
        ),
        blocked: [...runtime.store.since(0, { types: ["network.blocked"] })],
      };
      process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    } else {
      throw new HqError("VALIDATION_FAILED", "Usage: gate-run.js seed|evidence --project <id> …");
    }
  } finally {
    runtime.close();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(
    `${isHqError(error) ? `${error.message}${error.fix === undefined ? "" : `\nFix: ${error.fix}`}` : String(error)}\n`,
  );
  process.exitCode = 1;
});
