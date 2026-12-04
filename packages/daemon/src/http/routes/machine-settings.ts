import type { FastifyInstance } from "fastify";
import { HqError, hqErrorFromZod, PutMachineSettingsBodySchema } from "@kdsah-hq/shared";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { HqHome } from "../../home.js";
import type { ProjectRegistry } from "../../projects/registry.js";
import { readMachineSettings, updateMachineSettings } from "../../settings/machine.js";

/**
 * This machine's settings (ADR 0056): the sandbox mode (OQ-24: machine-wide, no passkey) and the
 * notification choices. Agents already hired keep the sandbox they run in; the next hire uses the new
 * mode, so hires waiting for a first choice are tried again at once.
 */
export const registerMachineSettingsRoutes = (
  app: FastifyInstance,
  deps: { home: HqHome; registry: ProjectRegistry; supervisor: AgentSupervisor | undefined },
): void => {
  const { home, registry, supervisor } = deps;

  app.get("/api/settings", () => readMachineSettings(home));

  app.put("/api/settings", (request) => {
    const parsed = PutMachineSettingsBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The settings are not valid", parsed.error);
    }
    const before = readMachineSettings(home);
    if (before.error !== undefined) {
      throw new HqError("CONFLICT", "This machine's settings file cannot be read", {
        fix: `Fix or remove ~/.kdsah-hq/settings.json (${before.error}), then try again.`,
      });
    }
    const body = parsed.data;
    updateMachineSettings(home, {
      ...(body.sandboxMode === undefined ? {} : { sandboxMode: body.sandboxMode }),
      ...(body.notifications === undefined ? {} : { notifications: body.notifications }),
    });
    if (body.sandboxMode !== undefined && body.sandboxMode !== before.sandboxMode) {
      // Where agents run is the machine's isolation: every change is logged.
      request.log.info(
        { from: before.sandboxMode, to: body.sandboxMode },
        "sandbox mode changed from Settings",
      );
      for (const project of registry.list()) {
        if (supervisor?.isWired(project.id) === true) {
          supervisor.reconcile(project.id).catch(() => undefined);
        }
      }
    }
    return readMachineSettings(home);
  });
};
