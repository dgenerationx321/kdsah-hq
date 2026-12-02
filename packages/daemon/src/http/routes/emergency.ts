import type { FastifyInstance } from "fastify";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import { mintAgentToken } from "../../agents/tokens.js";
import type { ProjectRegistry } from "../../projects/registry.js";

interface IdParams {
  id: string;
}

export interface EmergencyStopResult {
  /** Projects whose agents were all stopped (or that run no agents here). */
  stopped: string[];
  /** Projects where some agent could not be stopped (they stay paused; see the daemon log). */
  failed: string[];
}

/**
 * Emergency stop (§1.12, §2.3, ADR 0031): one call stops every agent of a project, or of every project.
 * The event and the pause are recorded first, so nothing is scheduled while agents are being stopped.
 * No passkey: stopping is always safe; resuming is the ordinary resume.
 */
export const registerEmergencyRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
): void => {
  /** A project this daemon runs no agents for: recorded and paused, nothing to stop. */
  const stopUnwired = (id: string, scope: "project" | "all"): void => {
    const runtime = registry.runtime(id);
    runtime.store.append({ type: "emergency.stop", scope }, { actor: "user" });
    registry.pause(id, "emergency");
    // Sessions can outlive a daemon restart: whatever still runs loses its token now.
    for (const agent of Object.values(runtime.engine.state("agents"))) {
      if (agent.status === "stopped") continue;
      runtime.store.append(
        {
          type: "agent.state",
          agentId: agent.id,
          status: "offline",
          reason: "project",
          tokenHash: mintAgentToken().tokenHash,
        },
        { actor: "hq" },
      );
    }
  };

  app.post<{ Params: IdParams }>(
    "/api/projects/:id/emergency-stop",
    async (request): Promise<EmergencyStopResult> => {
      const { id } = registry.get(request.params.id);
      if (supervisor?.isWired(id) !== true) {
        stopUnwired(id, "project");
        return { stopped: [id], failed: [] };
      }
      return supervisor.emergencyStop(id);
    },
  );

  app.post("/api/emergency-stop", async (): Promise<EmergencyStopResult> => {
    const unwired = registry
      .list()
      .map((p) => p.id)
      .filter((id) => supervisor?.isWired(id) !== true);
    for (const id of unwired) stopUnwired(id, "all");
    const wired =
      supervisor === undefined ? { stopped: [], failed: [] } : await supervisor.emergencyStop();
    return { stopped: [...unwired, ...wired.stopped], failed: wired.failed };
  });
};
