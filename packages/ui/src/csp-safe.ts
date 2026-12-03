import { z } from "zod";

/**
 * Imported first by `main.tsx`: zod compiles fast validators with `new Function`, which the UI's CSP
 * forbids (no `unsafe-eval`, ADR 0046). Jitless mode validates the same way without it, and without
 * probing for it (the probe alone is reported as a CSP violation).
 */
z.config({ jitless: true });
