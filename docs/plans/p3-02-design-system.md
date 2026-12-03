# P3-02 Design system and the UI package

Spec: full-project.md §1.15 (direction, palette, type, juice), §1.16 (first load < 1.5 s, office split
out), §1.20 (Vite, React, Tailwind, shadcn/ui restyled), §3.4 (UI items); docs/plans/phase-3.md §2 (the
design system) and §3; ADR 0024 (public route mode, token in the fragment); OQ-27 (fonts).
Status: In progress
Stopped at / next step: part A merged (PR #66); part B (Playwright, CI job `ui e2e`) built, in review.

Two PRs:

- **Part A — `feat/p3-design-system`:** `packages/ui`, tokens and their contrast test, fonts, strings,
  themes, base components, a component gallery, the daemon serving the build. ADR 0046.
- **Part B — `feat/p3-ui-e2e`:** Playwright: screenshots of the gallery (light / dark, English / Hindi),
  a CSP-violation check, keyboard focus; a CI job for it (Ubuntu, Windows) with screenshots as
  artifacts.

## Part A

### Package

- `packages/ui`: Vite 8 + React 19.2.9 (19.3 is a day old) + TypeScript strict, Tailwind 4.3.5
  (`@tailwindcss/vite`); `tsc -b` type-checks it (DOM lib, `jsx: react-jsx`), `vite build` writes `dist/`.
- Root `build` also runs the UI build; CI's `pnpm build` covers it on every job.
- Dependencies (pinned, at least two weeks old, licences checked): react, react-dom 19.2.9 (MIT);
  radix-ui 1.8.1 (MIT) for accessible primitives; @fontsource/silkscreen, @fontsource-variable/geist,
  @fontsource/jetbrains-mono, @fontsource/noto-sans-devanagari 5.3.0 (OFL-1.1, OQ-27). Dev: vite (root),
  @vitejs/plugin-react 6.3.0, tailwindcss + @tailwindcss/vite 4.3.5, @types/react 19.2.18,
  @types/react-dom 19.2.7 (MIT).

### Tokens (phase-3.md §2.1, §2.2)

- `src/design/tokens.ts`: primitives → semantic tokens per theme → component tokens, typed; the CSS
  (custom properties for dark, light and `prefers-color-scheme`, plus the Tailwind `@theme` mapping) is
  generated from it by a small Vite plugin into a real stylesheet (the CSP allows no inline style).
- `tokens.test.ts`: every text/background pair ≥ 4.5:1 and every UI-part pair (input borders, focus ring,
  status glyphs) ≥ 3:1 in both themes (WCAG 2.x relative luminance).
- Lint: no raw colour literals in `packages/ui/src` outside `design/tokens.ts`.

### Type, strings, motion

- Fonts self-hosted through the fontsource packages (woff2 files hashed into `dist/assets`): Silkscreen
  for Latin headings, Geist for UI text, JetBrains Mono (tabular) for numbers, Noto Sans Devanagari for
  Hindi; `THIRD_PARTY_NOTICES.md` lists them with the OFL notice.
- `src/i18n/en.ts` and `hi.ts` with the same typed keys (a missing key fails typecheck); `useT()`;
  language from the browser setting, then the user's toggle (kept in `localStorage`, with a fallback).
  Lint refuses visible JSX text and literal `aria-label` / `title` / `alt` / `placeholder` strings.
- Theme: system / light / dark (`data-theme` on `<html>`); reduced motion from the OS or the toggle
  (`data-motion="reduced"`): every transition token becomes 0 ms.

### Base components (restyled, never the default shadcn look)

Button (primary marigold, secondary, ghost, danger), IconButton, Badge + StatusGlyph (shape + label for
every state), Panel (HUD panel with the hard offset shadow, data panel with border only), Field / Input,
Toggle (theme, language, motion), Kbd (hotkey hint), Dialog (Radix, focus-trapped), Tooltip (Radix),
Meter (progress with label). Focus ring: 2 px marigold with an ink outline.

### Gallery and the app shell stub

- `/__gallery`: every component, every state, in the current theme and language — a lazy chunk in
  production builds too, so Playwright screenshots the served build.
- The production build has a minimal shell (the HQ wordmark, the token check, "screens arrive with
  P3-04") so the served page is real; the screens come in later tasks.

### Serving (ADR 0046)

- The daemon serves `packages/ui/dist` under ADR 0024's `public` mode: `/` and client routes get
  `index.html` (`no-store`); `/assets/*` immutable; host check; CSP built from `default-src 'none'`:
  `script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'
ws://localhost:<port> ws://127.0.0.1:<port>; base-uri 'none'; form-action 'none'; frame-ancestors
'none'`, plus `nosniff`, `no-referrer`, `X-Frame-Options: DENY`. A missing build answers a plain page
  saying how to build it. `/api/browser-link` points to `/`; `/passkey` keeps working until P3-05.
- Bundle budget (CI): the entry script and stylesheet together ≤ 180 kB gzipped.

## Tests

- Tokens: contrast table; generated CSS has every token for both themes.
- Strings: parity (typecheck) plus a test that no Hindi string is empty or equal to a placeholder.
- Daemon: `/` serves the shell with the CSP and headers, assets cached immutable, client routes fall back
  to `index.html`, path traversal refused, a missing build answers the plain page, the API still needs the
  token.
- Budget script unit-tested on a fake `dist`.

## Part B (built)

- `tests/e2e` (Playwright 1.65.1, Apache-2.0): a real daemon (harness, in-memory secrets) serves the real
  build. Tests: the gallery in dark / light × English / Hindi (attributes, the token colours on the
  primary button, no CSP violation, full-page screenshots); the shell's fonts load under the CSP; the
  dialog opens, locks scroll through the nonce and traps focus with no violation; keyboard focus ring on
  the theme control; reduced motion stills transitions.
- CI job `ui e2e` on Ubuntu and Windows uploads the screenshots as artifacts (`ui-screenshots-<os>`); a
  UI PR links them. These jobs must be green like the other three.
- Found and fixed on the way: Tailwind's palette reset came after the token colours and erased them
  (merged in part A); a unit test now pins its order and the e2e checks the rendered colour.
