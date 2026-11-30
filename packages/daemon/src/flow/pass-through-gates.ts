import type { GateRunner } from "@kdsah-hq/shared";

/**
 * Phase 0 GateRunner (OQ-2): no check commands configured and no gates required, so every PR passes.
 * Phase 2 replaces it with the real checks runner (lint, typecheck, test, build) and gate agents.
 */
export const passThroughGateRunner: GateRunner = {
  runChecks: () => Promise.resolve({ ok: true, report: { verdict: "pass", findings: [] } }),
  dispatch: () => undefined,
};
