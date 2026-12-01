import { defineConfig } from "vitest/config";

const sourceConditions = ["@kdsah-hq/source"];

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { conditions: sourceConditions },
        test: {
          name: "unit",
          environment: "node",
          globalSetup: ["./tests/setup/build-runtime.ts"],
          // Many tests run real git and real processes; shared CI runners can be slow.
          testTimeout: 30_000,
          hookTimeout: 30_000,
          include: ["packages/*/src/**/*.test.ts"],
        },
      },
      {
        resolve: { conditions: sourceConditions },
        test: {
          name: "scenario",
          environment: "node",
          globalSetup: ["./tests/setup/build-runtime.ts"],
          testTimeout: 120_000,
          hookTimeout: 120_000,
          include: ["tests/scenario/**/*.test.ts"],
        },
      },
    ],
  },
});
