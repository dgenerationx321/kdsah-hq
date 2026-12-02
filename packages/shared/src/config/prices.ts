import { z } from "zod";
import { parseConfig } from "./parse.js";

export const PRICES_VERSION = 1;

const perMillion = z.number().nonnegative();

/**
 * `prices.json` (§1.14): per-model rates in USD per million tokens, versioned and updatable without a
 * release; never hardcoded. A model missing from the table has no cost estimate (shown as unknown).
 */
export const PricesSchema = z.strictObject({
  version: z.literal(PRICES_VERSION),
  updatedAt: z.iso.date(),
  currency: z.literal("USD"),
  models: z.record(
    z.string().min(1),
    z.strictObject({
      input: perMillion,
      output: perMillion,
      cacheRead: perMillion.optional(),
      cacheWrite: perMillion.optional(),
    }),
  ),
});
export type Prices = z.infer<typeof PricesSchema>;

export const parsePrices = (text: string, path = "prices.json"): Prices =>
  parseConfig(PricesSchema, text, "json", path, PRICES_VERSION);
