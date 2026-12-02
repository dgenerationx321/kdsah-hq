import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePrices, type Logger, type Prices } from "@kdsah-hq/shared";
import { loadShippedPrices } from "@kdsah-hq/skills";

/** `~/.kdsah-hq/prices.json` (§1.14, ADR 0032): replaces the shipped table when present and valid. */
export const PRICES_FILE = "prices.json";

/**
 * The price table in force (ADR 0032 §1): the home override when it parses, else the table shipped with
 * HQ. Read per call but parsed once per file content, so an edited override applies without a restart
 * and a damaged one warns once.
 */
export const createPriceTable = (homeRoot: string, logger?: Logger): (() => Prices) => {
  const shipped = loadShippedPrices();
  let last: { text: string | undefined; prices: Prices } = { text: undefined, prices: shipped };
  return () => {
    let text: string | undefined;
    try {
      text = readFileSync(join(homeRoot, PRICES_FILE), "utf8");
    } catch {
      text = undefined;
    }
    if (text === last.text) return last.prices;
    let prices = shipped;
    if (text !== undefined) {
      try {
        prices = parsePrices(text, `~/.kdsah-hq/${PRICES_FILE}`);
      } catch (error) {
        logger?.warn({ err: error }, "prices.json is not valid; using the table shipped with HQ");
      }
    }
    last = { text, prices };
    return prices;
  };
};
