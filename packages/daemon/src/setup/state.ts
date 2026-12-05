import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSettingsJson, type SetupStateView } from "@kdsah-hq/shared";
import type { AccountRepository } from "../accounts/repository.js";
import type { HqHome } from "../home.js";
import type { TelegramService } from "../notify/telegram.js";
import type { ProjectRegistry } from "../projects/registry.js";
import { readMachineSettings, updateMachineSettings } from "../settings/machine.js";

export interface SetupStateDeps {
  home: HqHome;
  registry: ProjectRegistry;
  accounts: AccountRepository;
  hasPasskey: () => boolean;
  telegram: TelegramService | undefined;
}

/** When this machine finished the wizard, if it did (a file that cannot be read counts as not). */
const finishedAt = (home: HqHome): string | undefined => {
  const path = join(home.root, "settings.json");
  if (!existsSync(path)) return undefined;
  try {
    return parseSettingsJson(readFileSync(path, "utf8")).setup?.finishedAt;
  } catch {
    return undefined;
  }
};

/**
 * What setup has done so far (§1.17, ADR 0064), from real state only — no probes and no provider calls,
 * so the UI can ask on every load. A machine set up through the CLI before the wizard existed (a sandbox
 * mode, a passkey and a project) is not sent into the wizard.
 */
export const setupState = async (
  deps: SetupStateDeps,
  projectId: string | undefined,
): Promise<SetupStateView> => {
  const { home, registry, accounts } = deps;
  const machine = readMachineSettings(home);
  const all = await accounts.list();
  const projects = registry.list();
  const passkey = deps.hasPasskey();
  const done = finishedAt(home);
  const telegram = deps.telegram === undefined ? undefined : await deps.telegram.status();
  let project: SetupStateView["project"];
  if (projectId !== undefined) {
    const p = registry.get(projectId);
    project = {
      id: p.id,
      name: p.name,
      ...(p.remoteUrl === undefined ? {} : { remoteUrl: p.remoteUrl }),
      ...(p.provider === undefined ? {} : { provider: p.provider }),
      inputs: registry.runtime(p.id).engine.state("spec").current?.inputs.length ?? 0,
    };
  }
  return {
    firstRun:
      done === undefined && !(machine.sandboxMode !== null && passkey && projects.length > 0),
    ...(done === undefined ? {} : { finishedAt: done }),
    sandboxMode: machine.sandboxMode,
    projects: projects.length,
    aiAccounts: accounts.aiAccounts().length,
    repoAccounts: all.filter(
      (a) =>
        (a.provider === "github" || a.provider === "gitlab") && a.kind === "pat" && a.hasSecret,
    ).length,
    passkey,
    telegram: { connected: telegram?.connected ?? false, paired: telegram?.paired ?? false },
    ...(project === undefined ? {} : { project }),
  };
};

/** Records that the wizard was finished on this machine. */
export const finishSetup = (home: HqHome, now: Date): string => {
  const at = now.toISOString();
  updateMachineSettings(home, { setup: { finishedAt: at } });
  return at;
};
