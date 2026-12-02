#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  createChildProcessSessionHost,
  createFakeAgentAdapter,
  FakeScriptSchema,
} from "@kdsah-hq/adapters-agent/testing";
import { createLocalBareGitProvider } from "@kdsah-hq/adapters-git/testing";
import { HqError, isHqError } from "@kdsah-hq/shared";
import type { AgentWiring } from "../agents/supervisor.js";
import { passThroughGateRunner } from "../flow/pass-through-gates.js";
import { resolveHome } from "../home.js";
import { startDaemon } from "../lifecycle/daemon.js";
import { createMemorySecretStore } from "../secrets/keychain.js";

/**
 * TEST-ONLY daemon entry (ADR 0001): a real daemon process whose agents are fake agents, sessions are
 * detached child processes, and git provider is a local bare repo — so the Phase 0 gate can hard-kill
 * a real daemon mid-task. `main.ts` never contains this wiring; this file is not a published bin.
 *
 * Usage: node dist/testing/main-fake.js <config.json>
 */
const ConfigSchema = z.strictObject({
  port: z.number().int().min(1).max(65_535),
  bare: z.string().min(1),
  defaultBranch: z.string().default("main"),
  pollMs: z.number().int().positive().default(250),
  /** Small values make the gate really write and load projection snapshots. */
  snapshotEvery: z.number().int().positive().optional(),
  /** Extra environment for agent processes (e.g. KDSAH_FAKE_PAUSE). */
  agentEnv: z.record(z.string(), z.string()).default({}),
  /** Script per agent id. */
  scripts: z.record(z.string(), FakeScriptSchema),
});

const main = async (): Promise<void> => {
  const path = process.argv[2];
  if (path === undefined)
    throw new HqError("VALIDATION_FAILED", "Usage: main-fake.js <config.json>");
  const config = ConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const home = resolveHome();
  const url = `http://127.0.0.1:${String(config.port)}`;

  const wiring: AgentWiring = {
    pollMs: config.pollMs,
    forProject: (projectId, tokens) => ({
      adapterFor: () =>
        createFakeAgentAdapter({
          hqUrl: () => url,
          tokenFor: (agentId) => tokens.tokenFor(agentId),
          scriptFor: (agent) => {
            const script = config.scripts[agent.id];
            if (script === undefined) {
              throw new HqError("VALIDATION_FAILED", `No fake script for agent ${agent.id}`);
            }
            return script;
          },
          provider: { kind: "local", bare: config.bare },
          defaultBranch: config.defaultBranch,
        }),
      sessionHost: createChildProcessSessionHost({
        workspaceOf: (agentId) => join(home.agentsDir(projectId), agentId),
      }),
      provider: createLocalBareGitProvider({
        bare: config.bare,
        defaultBranch: config.defaultBranch,
      }),
      remote: config.bare,
      gateRunner: passThroughGateRunner,
      sessionEnv: config.agentEnv,
    }),
  };

  const daemon = await startDaemon({
    home,
    version: "0.0.0-test",
    port: config.port,
    agents: wiring,
    secretStore: createMemorySecretStore(),
    ...(config.snapshotEvery === undefined ? {} : { snapshotEvery: config.snapshotEvery }),
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void daemon.stop(signal);
    });
  }
  await daemon.stopped;
};

main().catch((error: unknown) => {
  process.stderr.write(`${isHqError(error) ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
