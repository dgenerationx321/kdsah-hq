import type { FastifyInstance } from "fastify";
import { wideningChanges } from "@kdsah-hq/core";
import {
  HqError,
  hqErrorFromZod,
  PutSettingsBodySchema,
  type ProjectSettings,
  type SettingsView,
} from "@kdsah-hq/shared";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { WindowedApprovals } from "../../approvals/passkey-window.js";
import type { ProjectRegistry } from "../../projects/registry.js";
import { readFileSettings, settingsHash } from "../../projects/settings.js";

/**
 * The settings a change is measured from. A project without settings yet (its `project.json` cannot be
 * read, so nothing could be seeded) refuses changes: measuring them from defaults would let a change drop
 * a budget the file still enforces, with no passkey.
 */
export const currentSettings = (registry: ProjectRegistry, projectId: string): ProjectSettings => {
  const settings = registry.settings(projectId);
  if (settings === undefined) {
    throw new HqError(
      "CONFLICT",
      "This project has no settings yet: its project.json cannot be read",
      {
        fix: "Fix or restore .kdsah-hq/project.json in the project's folder, then open Settings again.",
      },
    );
  }
  return settings;
};

/** The passkey binding of a settings change (ADR 0043): from exactly these settings to those. */
export const settingsBinding = (
  projectId: string,
  from: ProjectSettings,
  to: ProjectSettings,
): { kind: "settings"; projectId: string; fromHash: string; toHash: string } => ({
  kind: "settings",
  projectId,
  fromHash: settingsHash(from),
  toHash: settingsHash(to),
});

const view = (registry: ProjectRegistry, projectId: string): SettingsView => {
  const project = registry.get(projectId);
  const row = registry.runtime(projectId).engine.state("settings").current;
  const settings = registry.settings(projectId) ?? null;
  const file = readFileSettings(project.repoRoot);
  return {
    settings,
    source: row?.source ?? "file",
    file,
    fileDiffers: "hash" in file && row !== undefined && file.hash !== row.fileHash,
  };
};

/**
 * Project settings (§2.3, OQ-28, ADR 0043). The committed files seed them; afterwards they live in the
 * event log and HQ never writes the repo files. A change that widens what HQ may do or spend needs a
 * passkey approval bound to exactly that change; a narrowing one applies at once.
 */
export const registerSettingsRoutes = (
  app: FastifyInstance,
  deps: {
    registry: ProjectRegistry;
    approvals: WindowedApprovals;
    supervisor: AgentSupervisor | undefined;
  },
): void => {
  const { registry, approvals, supervisor } = deps;

  app.get<{ Params: { id: string } }>("/api/projects/:id/settings", (request) =>
    view(registry, registry.get(request.params.id).id),
  );

  app.put<{ Params: { id: string } }>("/api/projects/:id/settings", async (request) => {
    const project = registry.get(request.params.id);
    const parsed = PutSettingsBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The settings are not valid", parsed.error);
    }
    const body = parsed.data;
    const from = currentSettings(registry, project.id);
    const to = body.settings;
    if (body.acceptFileHash !== undefined) {
      const file = readFileSettings(project.repoRoot);
      if (!("hash" in file) || file.hash !== body.acceptFileHash) {
        throw new HqError("CONFLICT", "The project's settings files changed since you looked", {
          fix: "Open Settings again and review the files' values.",
        });
      }
      if (settingsHash(to) !== file.hash) {
        throw new HqError("VALIDATION_FAILED", "Accepting the files means taking their values", {
          fix: "Send the files' settings exactly as Settings shows them.",
        });
      }
    }
    const unchanged = settingsHash(from) === settingsHash(to);
    if (unchanged && body.acceptFileHash === undefined) return view(registry, project.id);
    const widening = wideningChanges(from, to);
    let passkeyId: string | undefined;
    if (widening.length > 0) {
      const binding = settingsBinding(project.id, from, to);
      // Without a proof only the user's passkey window may let it through (ADR 0082).
      if (body.approval === undefined && !approvals.skips(binding)) {
        throw new HqError(
          "APPROVAL_REQUIRED",
          `These changes need your passkey: ${widening.join("; ")}`,
          {
            fix: "Confirm the change with your passkey (Windows Hello, Touch ID or a security key).",
          },
        );
      }
      ({ passkeyId } = await approvals.verify(body.approval, binding));
    }
    // Another change landed while the passkey was asked: this one was measured against old settings.
    if (settingsHash(currentSettings(registry, project.id)) !== settingsHash(from)) {
      throw new HqError("CONFLICT", "The settings changed while you were confirming", {
        fix: "Open Settings again and make the change on the current values.",
      });
    }
    registry.runtime(project.id).store.appendMany(
      [
        // Who confirmed a widening change, for the audit (ADR 0045).
        ...(passkeyId === undefined
          ? []
          : [{ type: "approval.confirmed" as const, scope: "settings" as const, passkeyId }]),
        {
          type: "settings.changed",
          settings: to,
          source: "user",
          ...(body.acceptFileHash === undefined ? {} : { fileHash: body.acceptFileHash }),
        },
      ],
      { actor: "user" },
    );
    // New limits take effect at once: the next pass schedules with them.
    if (supervisor?.isWired(project.id) === true) {
      supervisor.reconcile(project.id).catch(() => undefined);
    }
    return view(registry, project.id);
  });
};
