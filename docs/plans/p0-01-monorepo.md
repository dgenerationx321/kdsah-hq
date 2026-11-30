# P0-01 Monorepo, TypeScript strict, Vitest, lint, CI

Spec: full-project.md §1.2 (platforms, licence), §1.20 (monorepo, stack), §1.21 (Phase 0 first item),
§2.8 (testing pyramid), §3.1, §3.4. Phase plan: docs/plans/phase-0.md → P0-01.
Goal: an empty but fully wired pnpm monorepo where lint, typecheck, unit and scenario test commands run
green on macOS, Ubuntu, Windows and bare Linux in CI, and `core` purity is enforced by lint.
Branch: `feat/p0-monorepo`
Status: Done (merged via #3 on 2026-11-30; #2 was merged into the stacked base by mistake, see #3)
Stopped at / next step: done. CI green on all 4 OSes for commit ecc55ec (run 46464416356 on #2).

## Files

Root

- `package.json`: private, `"type": "module"`, `packageManager: pnpm@<pinned>`, `engines.node: ">=22.12"`,
  scripts below, dev dependencies only
- `pnpm-workspace.yaml`: `packages/*`
- `.npmrc`: `engine-strict=true`, `save-exact=true`
- `.nvmrc`: `22`
- `.gitattributes`: `* text=auto eol=lf` (this machine has `core.autocrlf` on; without this, Windows
  checkouts get CRLF and Prettier/lint differ between OSes)
- `.gitignore`: `node_modules/`, `dist/`, `coverage/`, `*.tsbuildinfo`, `reference/`, `.env*`
- `.editorconfig`, `.prettierrc.json`, `.prettierignore` (Prettier ignores `docs/full-project.md` so the
  spec is never reformatted by a tool)
- `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`,
  `module`/`moduleResolution: NodeNext`, `target: ES2023`, `declaration`, `composite`
- `tsconfig.json`: solution file with project references to every package
- `eslint.config.js`: flat config; `@eslint/js` recommended + typescript-eslint `strictTypeChecked` +
  `stylisticTypeChecked`; `@typescript-eslint/no-explicit-any: error`; `import-x/no-default-export: error`
  (config files exempt); `eslint-config-prettier` last
- Core purity rule, scoped to `packages/core/**`: `no-restricted-imports` banning `node:fs`,
  `node:fs/promises`, `node:net`, `node:http`, `node:https`, `node:child_process`, `node:timers`,
  `node:worker_threads`, `node:os` (and the bare names `fs`, `net`, …), `better-sqlite3`, `drizzle-orm`;
  `no-restricted-globals` for `setTimeout`, `setInterval`, `setImmediate`, `fetch`, `process`
- `vitest.config.ts`: `test.projects` with `unit` (`packages/*/src/**/*.test.ts`) and `scenario`
  (`tests/scenario/**/*.test.ts`), Node environment
- `tests/scenario/.gitkeep`
- `.changeset/config.json` + `.changeset/README.md` (Changesets set up now so every later PR can add one;
  publishing waits for Phase 4)
- `LICENSE` (Apache-2.0, §1.2; legal check still open per §1.22), `THIRD_PARTY_NOTICES.md` (header only)
- `README.md`: one paragraph and the commands list (Development section grows in P0-12)

Packages: `packages/{shared,core,daemon,adapters-agent,adapters-git,cli}/`, each with

- `package.json`: `@kdsah-hq/<name>`, private, `"type": "module"`, `exports` → `./dist/index.js` + types,
  `build: tsc -b`, workspace deps only (`core → shared`, `daemon → core, shared, adapters-*`,
  `cli → shared`, `adapters-* → shared`)
- `tsconfig.json` extending the base, `rootDir: src`, `outDir: dist`, references to its deps
- `src/index.ts` with one named export (`PACKAGE_NAME`), `src/index.test.ts` smoke test
- `packages/cli/package.json` also has `bin: { "kdsah-hq": "./dist/bin.js" }` with a stub `src/bin.ts`
  printing version (real commands in P0-07)

CI: `.github/workflows/ci.yml`

- Triggers: `pull_request`, `push` to `master`
- Matrix: `ubuntu-latest`, `macos-latest`, `windows-latest` with `actions/setup-node` Node 22 +
  `pnpm/action-setup`; plus job `bare-linux` running in container `node:22-bookworm-slim` with only git
  installed (no gh, glab, tmux, Docker), per OQ-8
- Steps: checkout → `pnpm install --frozen-lockfile` → `pnpm lint` → `pnpm typecheck` → `pnpm test` →
  `pnpm test:scenario` → `pnpm build`
- `permissions: contents: read`; actions pinned to full commit SHAs

Scripts (root): `build: tsc -b`, `dev: tsc -b --watch` (daemon dev runner arrives in P0-05),
`lint: eslint . && prettier --check .`, `format: prettier --write .`, `typecheck: tsc -b` (project
references cannot use `--noEmit`; the incremental build into git-ignored `dist/` is the typecheck),
`test: vitest run --project unit`, `test:scenario: vitest run --project scenario --passWithNoTests`.

## Dependencies (all dev, root, pinned exactly; licences checked on npm 2026-11-30)

| Package                | Version                     | Licence    | Why                                                              |
| ---------------------- | --------------------------- | ---------- | ---------------------------------------------------------------- |
| typescript             | 6.0.3                       | Apache-2.0 | Compiler. Not 7.x: typescript-eslint 8.74 supports `<6.1.0` only |
| @types/node            | 22.20.7                     | MIT        | Node 22 API types (our minimum)                                  |
| vitest                 | 5.1.2                       | MIT        | Test runner (§1.20)                                              |
| vite                   | 8.4.0                       | MIT        | Required peer of vitest 5                                        |
| eslint                 | 10.16.0                     | MIT        | Lint                                                             |
| @eslint/js             | 10.0.1                      | MIT        | ESLint recommended rules                                         |
| typescript-eslint      | 8.74.0                      | MIT        | TS lint rules, type-aware                                        |
| eslint-plugin-import-x | 4.18.1                      | MIT        | `no-default-export`                                              |
| eslint-config-prettier | 10.1.9                      | MIT        | Turn off rules Prettier owns                                     |
| prettier               | 3.10.1                      | MIT        | Formatting                                                       |
| @changesets/cli        | 3.1.0                       | MIT        | Changesets (§1.20, DoD)                                          |
| pnpm                   | 12.3.4 via `packageManager` | MIT        | Matches the installed version                                    |

No runtime dependencies in this task.

## Interfaces

None. Package boundaries only: `core` and the adapters may depend on `shared`; nothing depends on `daemon`
or `cli`.

## Tests

- One smoke test per package (imports `PACKAGE_NAME`, asserts its value).
- `packages/core/src/purity.test.ts`: runs ESLint programmatically on fixtures in
  `packages/core/test-fixtures/` (excluded from the normal lint run): `import { readFileSync } from
'node:fs'` and `setTimeout(...)` must produce errors; a pure fixture must produce none.
- Lint test for `no-default-export` and `no-explicit-any` via the same fixture mechanism.
- `pnpm test:scenario` runs with no tests and exits 0.

## Acceptance

- Fresh clone: `pnpm install --frozen-lockfile && pnpm lint && pnpm typecheck && pnpm test &&
pnpm test:scenario && pnpm build` succeeds locally (Windows) and in all four CI jobs.
- The purity test fails if the core restriction is removed from `eslint.config.js`.
- Checkout on Windows leaves files with LF endings.
- PR opened against `master` with test output and the §3.4 checklist. No changeset: this task changes
  no published package, and the PR says so.

## Risks

- **ESLint 10 + typescript-eslint flat config edge cases** on type-aware rules across project references
  → use `projectService: true`; if it fails on Windows paths, fall back to explicit `project` list.
- **Bare Linux container** lacks build tools; fine now (no native deps), matters in P0-03 (better-sqlite3).
- **CI on GitHub** needs the branch pushed; pushing and opening the PR are done only after you confirm.

## Implementation notes

- Packages export `./src/index.ts` under the custom condition `@kdsah-hq/source`; Vitest resolves that
  condition, so tests run against source without a build. `tsc` and Node use `dist/`.
- The purity test lints real fixtures with the repo's `eslint.config.js` (`ignore: false`). Checked by
  mutation: removing `corePurity` from the config fails 2 tests.
- `CLAUDE.md` added to `.prettierignore` next to the spec, so tools never reformat the instruction files.
- Actions pinned to SHAs: checkout v7.0.1, pnpm/action-setup v6.1.1, setup-node v7.1.0.

## Follow-ups

- `dist/` contains compiled test files; excluded from publishing by `files`, revisit when packages ship
  (Phase 4).
