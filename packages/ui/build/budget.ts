import { gzipSync } from "node:zlib";

/** First-load budget (§1.16 "first load < 1.5 s"): the entry script and stylesheet together, gzipped. */
export const FIRST_LOAD_BUDGET_KB = 180;

export interface BuiltFile {
  fileName: string;
  /** True for the entry chunk and the stylesheets it pulls in; false for lazy chunks and fonts. */
  initial: boolean;
  source: string | Uint8Array;
}

/** The gzipped size of the files the first paint needs, and whether it fits the budget. */
export const firstLoad = (
  files: readonly BuiltFile[],
  budgetKb = FIRST_LOAD_BUDGET_KB,
): { kb: number; ok: boolean; files: string[] } => {
  const initial = files.filter((f) => f.initial);
  const bytes = initial.reduce((sum, f) => sum + gzipSync(f.source).length, 0);
  const kb = Math.round((bytes / 1024) * 10) / 10;
  return { kb, ok: kb <= budgetKb, files: initial.map((f) => f.fileName) };
};
