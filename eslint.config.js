// @ts-check
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import importX from "eslint-plugin-import-x";
import tseslint from "typescript-eslint";

/**
 * packages/core is pure: no fs, network, processes, timers or databases.
 * Adapters are injected by packages/daemon through interfaces from packages/shared.
 * (CLAUDE.md "Architecture rules"; full-project.md §2.2.)
 */
const bannedNodeModules = [
  "fs",
  "fs/promises",
  "net",
  "http",
  "https",
  "http2",
  "dgram",
  "dns",
  "tls",
  "child_process",
  "cluster",
  "timers",
  "timers/promises",
  "worker_threads",
  "os",
  "process",
];

const corePurity = {
  files: ["packages/core/**/*.ts"],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        paths: [
          ...bannedNodeModules.flatMap((name) => [
            { name, message: "core is pure: inject I/O through a port from @kdsah-hq/shared." },
            {
              name: `node:${name}`,
              message: "core is pure: inject I/O through a port from @kdsah-hq/shared.",
            },
          ]),
          { name: "better-sqlite3", message: "core is pure: storage goes through EventStorage." },
        ],
        patterns: [
          { group: ["drizzle-orm", "drizzle-orm/*"], message: "core is pure: no database code." },
        ],
      },
    ],
    "no-restricted-globals": [
      "error",
      ...["setTimeout", "setInterval", "setImmediate", "clearTimeout", "clearInterval"].map(
        (name) => ({ name, message: "core is pure: use the Clock port for time." }),
      ),
      { name: "fetch", message: "core is pure: no network." },
      { name: "process", message: "core is pure: no process access." },
    ],
  },
};

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/coverage/**",
      "**/node_modules/**",
      "reference/**",
      ".tsbuild/**",
      // Lint fixtures are linted only by packages/core/src/purity.test.ts (with ignore: false).
      "packages/core/test-fixtures/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["packages/core/test-fixtures/*.ts"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { "import-x": importX },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "import-x/no-default-export": "error",
    },
  },
  corePurity,
  {
    // Root tool config files are not part of any package tsconfig and must default-export.
    files: ["*.js", "*.ts"],
    ...tseslint.configs.disableTypeChecked,
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      "import-x/no-default-export": "off",
    },
  },
  prettier,
);
