export {
  createFakeAgentAdapter,
  fakeAgentBin,
  type FakeAgentAdapterOptions,
} from "../fake/adapter.js";
export { runFakeAgent, type RunnerDeps } from "../fake/runner.js";
export {
  FAKE_DIR,
  FakeAgentConfigSchema,
  FakeScriptSchema,
  type FakeAgentConfig,
  type FakeScript,
  type FakeScriptInput,
  type FakeStep,
} from "../fake/script.js";
export { createChildProcessSessionHost } from "../fake/session-host.js";
