import { updateMachineSettings, type HqHome } from "@kdsah-hq/daemon";

/**
 * `kdsah-hq sandbox <sbx|lite>` (ADR 0037): records where hired agents run in this machine's
 * `~/.kdsah-hq/settings.json` (owner-only), keeping its other settings. Settings in the UI writes the
 * same file through the daemon (ADR 0056).
 */
export const writeSandboxMode = (home: HqHome, mode: "sbx" | "lite"): void => {
  updateMachineSettings(home, { sandboxMode: mode });
};
