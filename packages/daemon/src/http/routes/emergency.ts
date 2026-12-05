import type { FastifyInstance } from "fastify";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import {
  emergencyStopAll,
  emergencyStopProject,
  type EmergencyStopResult,
} from "../../projects/control.js";
import type { ProjectRegistry } from "../../projects/registry.js";

export type { EmergencyStopResult } from "../../projects/control.js";

interface IdParams {
  id: string;
}

/**
 * Emergency stop (§1.12, §2.3, ADR 0031): one call stops every agent of a project, or of every project
 * (the same code Telegram's buttons run, ADR 0063).
 */
export const registerEmergencyRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
): void => {
  app.post<{ Params: IdParams }>(
    "/api/projects/:id/emergency-stop",
    (request): Promise<EmergencyStopResult> =>
      emergencyStopProject(registry, supervisor, request.params.id),
  );
  app.post("/api/emergency-stop", (): Promise<EmergencyStopResult> =>
    emergencyStopAll(registry, supervisor),
  );
};
