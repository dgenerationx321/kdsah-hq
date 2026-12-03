import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Starts one real daemon (in-memory secrets, a temporary home) serving `packages/ui/dist`, and hands
 * its address to the tests as `HQ_E2E_URL`. Returns the teardown. Needs `pnpm build` first.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const uiDist = fileURLToPath(new URL("../../packages/ui/dist", import.meta.url));
  const daemonDist = fileURLToPath(new URL("../../packages/daemon/dist", import.meta.url));
  if (!existsSync(join(uiDist, "index.html")) || !existsSync(daemonDist)) {
    throw new Error("The e2e tests run against the built daemon and UI: run pnpm build first.");
  }
  // Loaded after the check: without a build this import would fail with a bare module error.
  const { createHarness } = await import("@kdsah-hq/daemon/testing");
  const h = createHarness();
  try {
    const daemon = await h.daemon(h.home(), { uiDist });
    process.env.HQ_E2E_URL = `http://localhost:${String(daemon.port)}`;
  } catch (error) {
    await h.cleanup();
    throw error;
  }
  return () => h.cleanup();
}
