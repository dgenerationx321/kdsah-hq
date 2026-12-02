import type { Prices, Usage } from "@kdsah-hq/shared";

export type ModelRates = Prices["models"][string];

/** The longest model id HQ prices or records (ADR 0032). */
export const MAX_MODEL_ID = 200;
/** One date, context or version suffix at the end of a model id. */
const ONE_SUFFIX = /(?:-\d{8}|\[[^\]]*\]|@[^@]*)$/u;
const MAX_SUFFIXES = 4;

/**
 * A model's rates (ADR 0032 §1): the row for its id, else for the id it extends with only a date, context
 * or version suffix (`claude-sonnet-4-6-20260101`, `claude-opus-5-5[1m]`, `claude-opus-5-5@…`).
 * Never a looser prefix: an unknown `claude-opus-5-6` is not priced as `claude-opus-5`.
 */
export const ratesFor = (prices: Prices, model: string): ModelRates | undefined => {
  // A model id comes from a transcript the agent can write: bounded, and matched in linear time.
  if (model.length > MAX_MODEL_ID) return undefined;
  let id = model;
  for (let peeled = 0; peeled <= MAX_SUFFIXES; peeled += 1) {
    const rates = prices.models[id];
    if (rates !== undefined) return rates;
    const next = id.replace(ONE_SUFFIX, "");
    if (next === id || next === "") return undefined;
    id = next;
  }
  return undefined;
};

/**
 * What one usage costs in USD (§1.14 "tokens × price"), or undefined when the model has no price. Cache
 * rates default to 0.1× (read) and 1.25× (write) the input rate when the table has none.
 */
export const usdOf = (usage: Usage, rates: ModelRates | undefined): number | undefined => {
  if (rates === undefined) return undefined;
  const cacheRead = rates.cacheRead ?? rates.input * 0.1;
  const cacheWrite = rates.cacheWrite ?? rates.input * 1.25;
  return (
    (usage.inputTokens * rates.input +
      usage.outputTokens * rates.output +
      usage.cacheRead * cacheRead +
      usage.cacheWrite * cacheWrite) /
    1_000_000
  );
};

/** Several usages of one stop, summed per model (one `usage.recorded` per model, ADR 0032 §2). */
export const sumByModel = (usages: readonly Usage[]): Usage[] => {
  const byModel = new Map<string, Usage>();
  for (const u of usages) {
    const sum = byModel.get(u.model);
    byModel.set(
      u.model,
      sum === undefined
        ? {
            model: u.model,
            inputTokens: u.inputTokens,
            outputTokens: u.outputTokens,
            cacheRead: u.cacheRead,
            cacheWrite: u.cacheWrite,
          }
        : {
            model: u.model,
            inputTokens: sum.inputTokens + u.inputTokens,
            outputTokens: sum.outputTokens + u.outputTokens,
            cacheRead: sum.cacheRead + u.cacheRead,
            cacheWrite: sum.cacheWrite + u.cacheWrite,
          },
    );
  }
  return [...byModel.values()];
};
