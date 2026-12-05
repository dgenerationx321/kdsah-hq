/** Test-only helpers other packages' tests use (never used by the product). */
export { createTestAuthenticator, type TestAuthenticator } from "./test-authenticator.js";
export { createHarness } from "./harness.js";
export { addPasskey, resolveAction } from "./approvals-kit.js";
export { createPhase1World, until, type Phase1Agent, type Phase1World } from "./phase1-world.js";
export { createPhase2World, type Phase2World } from "./phase2-world.js";
export type { ProjectRuntime } from "../projects/runtime.js";
export { startFakeBotApi, type FakeBotApi } from "@kdsah-hq/notify-telegram/testing";
export { createSimulator, type Simulator } from "./simulator.js";
