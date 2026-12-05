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

/**
 * The office (§2.2, ADR 0058) imports only `shared` and pure `core`; its engine (layout, paths, sprites)
 * touches no I/O and no DOM, so it runs in Node, in a worker and in the page alike.
 */
const officeImports = {
  files: ["packages/office/src/**/*.ts"],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            group: [
              "@kdsah-hq/daemon",
              "@kdsah-hq/daemon/*",
              "@kdsah-hq/adapters-*",
              "@kdsah-hq/ui",
              "@kdsah-hq/cli",
            ],
            message: "The office imports only @kdsah-hq/shared and pure @kdsah-hq/core (§2.2).",
          },
        ],
      },
    ],
  },
};
/** The Telegram notifier (ADR 0062) is an adapter: it imports only `shared`, never HQ's other packages. */
const telegramImports = {
  files: ["packages/notify-telegram/src/**/*.ts"],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            group: ["@kdsah-hq/*", "!@kdsah-hq/shared", "!@kdsah-hq/shared/*"],
            message: "notify-telegram imports only @kdsah-hq/shared (ADR 0062).",
          },
        ],
      },
    ],
  },
};
const officeEnginePurity = {
  files: ["packages/office/src/{layout,path,sprites,life}/**/*.ts"],
  ignores: ["**/*.test.ts"],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        paths: bannedNodeModules.flatMap((name) => [
          { name, message: "The office engine is pure: no I/O." },
          { name: `node:${name}`, message: "The office engine is pure: no I/O." },
        ]),
        patterns: [
          {
            group: [
              "@kdsah-hq/daemon",
              "@kdsah-hq/daemon/*",
              "@kdsah-hq/adapters-*",
              "@kdsah-hq/ui",
              "@kdsah-hq/cli",
            ],
            message: "The office imports only @kdsah-hq/shared and pure @kdsah-hq/core (§2.2).",
          },
        ],
      },
    ],
    "no-restricted-globals": [
      "error",
      ...["window", "document", "fetch", "process", "localStorage", "navigator"].map((name) => ({
        name,
        message: "The office engine is pure: the renderer (part B) owns the DOM.",
      })),
    ],
  },
};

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

/**
 * packages/ui: colours only from the design tokens, visible text only from the string files (Hindi and
 * English from day one, §1.15; docs/plans/phase-3.md §2.6).
 */
const uiRules = {
  files: ["packages/ui/src/**/*.{ts,tsx}"],
  ignores: ["packages/ui/src/design/tokens.ts", "**/*.test.ts"],
  rules: {
    "no-restricted-syntax": [
      "error",
      // Colours: a hex value anywhere but a link target, or a CSS colour function.
      {
        selector:
          "Literal[value=/#[0-9a-fA-F]{3,8}\\b/]:not(JSXAttribute[name.name='href'] > Literal)",
        message: "Colours come from src/design/tokens.ts (use a semantic token).",
      },
      {
        selector: "TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}\\b/]",
        message: "Colours come from src/design/tokens.ts (use a semantic token).",
      },
      {
        selector: "Literal[value=/\\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\(/]",
        message: "Colours come from src/design/tokens.ts (use a semantic token).",
      },
      {
        selector: "TemplateElement[value.raw=/\\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\(/]",
        message: "Colours come from src/design/tokens.ts (use a semantic token).",
      },
      // Visible text: element children and text props, written directly or as an expression.
      {
        selector: "JSXText[value=/[A-Za-z\\u0900-\\u097F]/]",
        message:
          "Visible text comes from the string files (useT), so it exists in Hindi and English.",
      },
      {
        selector:
          "JSXElement > JSXExpressionContainer > :matches(Literal[value=/[A-Za-z\\u0900-\\u097F]/], TemplateLiteral)",
        message:
          "Visible text comes from the string files (useT), so it exists in Hindi and English.",
      },
      {
        selector:
          "JSXAttribute[name.name=/^(aria-label|title|alt|placeholder|label|description|text)$/] > Literal, JSXAttribute[name.name=/^(aria-label|title|alt|placeholder|label|description|text)$/] > JSXExpressionContainer > :matches(Literal, TemplateLiteral)",
        message:
          "Visible text comes from the string files (useT), so it exists in Hindi and English.",
      },
    ],
  },
};

/** Playwright loads its global setup by default export. */
const playwrightSetup = {
  files: ["tests/e2e/global-setup.ts"],
  rules: { "import-x/no-default-export": "off" },
};

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/coverage/**",
      "**/node_modules/**",
      "reference/**",
      // Claude Code worktrees (fresh-context reviewers) are other checkouts, not this one.
      ".claude/**",
      "**/.tsbuild/**",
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
  officeImports,
  officeEnginePurity,
  telegramImports,
  uiRules,
  playwrightSetup,
  {
    // Root tool config files are not part of any package tsconfig and must default-export.
    files: ["*.js", "*.ts", "packages/ui/vite.config.ts", "tests/e2e/playwright.config.ts"],
    ...tseslint.configs.disableTypeChecked,
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      "import-x/no-default-export": "off",
    },
  },
  prettier,
);
