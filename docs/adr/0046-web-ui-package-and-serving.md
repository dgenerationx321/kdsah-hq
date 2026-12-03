# ADR 0046: The web UI package and how the daemon serves it

Date: 2026-12-04 · Status: Accepted · Phase plan: docs/plans/phase-3.md §2–§3, P3-02 · OQ-27

## Context

Phase 3 brings the screens (§1.15, §1.20: Vite, React, Tailwind, restyled shadcn/ui). Until now the
daemon served one static page, `/passkey` (ADR 0024). The design system (phase-3.md §2) needs a single
source of tokens, contrast checked; Hindi and English from day one; and a first load under 1.5 s (§1.16).

## Decision

1. **Package:** `packages/ui` (Vite 8, React 19.2, TypeScript strict, Tailwind 4). `tsc -b` type-checks
   it; `vite build` writes `dist/`; the root `build` runs both. Radix primitives give accessible dialogs
   and tooltips, restyled; no shadcn default look.
2. **Tokens:** `src/design/tokens.ts` holds the palette, semantic roles per theme and component tokens.
   `src/design/css.ts` generates `src/design/tokens.css` (custom properties, theme by `data-theme`, reduced
   motion by `data-motion` or the OS, and the Tailwind `@theme` mapping); the build rewrites it and a test
   fails if the committed file is stale. A test checks WCAG AA for every text pair and 3:1 for every
   interface part, in both themes. Lint refuses raw colour literals outside `tokens.ts`.
3. **Strings:** `src/i18n/en.ts` and `hi.ts` with identical typed keys; lint refuses visible JSX text and
   literal `aria-label` / `title` / `alt` / `placeholder` / `label` / `description` / `text` props.
4. **Fonts (OQ-27):** Silkscreen, Geist, JetBrains Mono and Noto Sans Devanagari, self-hosted from their
   fontsource packages (OFL-1.1, listed in `THIRD_PARTY_NOTICES.md`); Hindi text and headings use the
   Devanagari face.
5. **Serving:** the daemon resolves the installed `@kdsah-hq/ui` package's `dist/` (overridable for
   tests) and serves it in the `public` route mode of ADR 0024 — no token for these files, the host check
   holds. Only listed client routes load the app (`/`, `/__gallery`, `/setup`, `/passkeys`, `/p/*`), so
   unknown paths still need the token. `index.html` is `no-store`; `/assets/<hashed name>` is immutable;
   names that are not flat hashed asset names are refused. CSP: `default-src 'none'; script-src 'self';
style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self' ws://localhost:<port>
ws://127.0.0.1:<port>; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none';
frame-ancestors 'none'`. A missing build answers 503 with how to build it. `/api/browser-link` also
   returns `appUrl` (the app with the token in the fragment); `/passkey` stays until the Passkeys screen
   (P3-05).
6. **Budget:** the build fails when the entry script and its stylesheet pass 180 kB gzipped; lazy chunks
   (the gallery now, the office later) and fonts do not count.
7. **Gallery:** `/__gallery` shows every component in every state; it is a lazy chunk in production builds
   too, so Playwright can screenshot the served build (P3-02 part B).

## Consequences

- Every later screen builds on these tokens, strings and components; the CSP has no `unsafe-*` and must
  stay that way (Playwright checks for violations in part B).
- The daemon package depends on `@kdsah-hq/ui` for its built files only.
- CI runs `ui e2e` (Playwright, Ubuntu and Windows) on every PR: CSP violations, focus, reduced motion,
  and screenshots in both themes and languages as artifacts. A UI PR merges only with it green.
