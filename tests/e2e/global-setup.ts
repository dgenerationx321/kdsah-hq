import { fileURLToPath } from "node:url";
import { createHarness } from "@kdsah-hq/daemon/testing";

/**
 * Starts one real daemon (in-memory secrets, a temporary home) serving `packages/ui/dist`, and hands
 * its address to the tests as `HQ_E2E_URL`. Returns the teardown.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const h = createHarness();
  const uiDist = fileURLToPath(new URL("../../packages/ui/dist", import.meta.url));
  const daemon = await h.daemon(h.home(), { uiDist });
  process.env.HQ_E2E_URL = `http://localhost:${String(daemon.port)}`;
  return () => h.cleanup();
}
