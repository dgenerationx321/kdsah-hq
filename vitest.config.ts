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
          include: ["packages/*/src/**/*.test.ts"],
        },
      },
      {
        resolve: { conditions: sourceConditions },
        test: {
          name: "scenario",
          environment: "node",
          include: ["tests/scenario/**/*.test.ts"],
        },
      },
    ],
  },
});
