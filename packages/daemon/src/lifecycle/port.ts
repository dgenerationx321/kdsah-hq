import { z } from "zod";
import { HqError } from "@kdsah-hq/shared";
import { DEFAULT_PORT } from "./daemon.js";

const PortSchema = z.coerce.number().int().min(0).max(65_535);

/** `--port` must be a whole number 0–65535 ("74x0" is refused, not read as 74). */
export const parsePort = (raw: string | undefined): number => {
  if (raw === undefined) return DEFAULT_PORT;
  const result = /^\d+$/.test(raw) ? PortSchema.safeParse(raw) : undefined;
  if (result?.success !== true) {
    throw new HqError("CONFIG_INVALID", `--port must be a number from 0 to 65535, not "${raw}"`, {
      fix: "Example: npx kdsah-hq --port 8420",
    });
  }
  return result.data;
};
